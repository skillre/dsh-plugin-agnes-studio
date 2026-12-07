/**
 * Model-facing tools.
 *
 * Two groups share one runtime:
 * - `media_image` / `media_video` generate media. The old `agnes_image` /
 *   `agnes_video` names stay registered as deprecated aliases for one release so
 *   existing presets and prompts keep working.
 * - `media_provider_*` let a Session configure providers (base URL, models, key
 *   REFERENCES, defaults) and test them, which is what makes the studio
 *   configurable by conversation instead of only by clicking.
 *
 * Contract notes, verified against the mounted DSH runtime:
 * - `ctx.tools.register(definition)` validates `parameters` and `output.schema`
 *   as RAW JSON Schema. `required` belongs on the OBJECT schema, never a leaf.
 * - `output.render(args, value)` returns content blocks; an `image` block carries
 *   `{ attachment }`.
 * - `attachments.saveImage({ data, mediaType, name })` returns the durable ref.
 * - Secrets are never accepted in a TOOL RESULT and never returned: a provider
 *   configuration names credential REFERENCES, and a key supplied here is written
 *   straight to the DSH credentials store.
 */

import type { Context } from '@deepseek-ai/cordis'
import { StudioError } from './errors.js'
import type { StudioRuntime } from './runtime.js'
import { normalizeProviderModelConfig } from './providers/catalog.js'
import {
  DEFAULT_PROVIDER_ID,
  PROVIDER_AUTH_KINDS,
  emptyProviderConfig,
  modelKey,
  normalizeProviderModels,
  preferredOption,
  preferredSeconds,
  type Generation,
  type ImageRequest,
  type MediaReference,
  type ModelSpec,
  type ProviderConfig,
  type ProviderKeyStatuses,
  type ProviderView,
  type VideoRequest,
} from './types.js'

/** The subset of the DSH tool registry this plugin uses. */
interface ToolExecution {
  readonly signal: AbortSignal
}
interface ContentBlock {
  readonly type: 'text'
  readonly text: string
}
interface ImageBlock {
  readonly type: 'image'
  readonly attachment: unknown
}
interface ToolDefinition {
  readonly name: string
  readonly description: string
  readonly parameters: Record<string, unknown>
  readonly output: {
    readonly schema: Record<string, unknown>
    render(args: unknown, value: unknown): readonly (ContentBlock | ImageBlock)[]
    presentationMeta?(args: unknown, value: unknown): Record<string, unknown>
  }
  execute(args: unknown, execution: ToolExecution): Promise<unknown>
  isConcurrencySafe?(args: unknown): boolean
  readonly timeoutMs?: number
}
interface Tools {
  register(definition: ToolDefinition): () => void
}

/** The attachment service face used to commit generated images. */
interface Attachments {
  saveImage(input: { data: Uint8Array; mediaType: string; name?: string }): Promise<unknown>
}

/** Read an optional Cordis service without declaring it required. */
function service<T>(ctx: Context, key: string): T | undefined {
  return ctx.get(key) as T | undefined
}

/** The image-generation argument shape the model supplies. */
export interface ImageArgs {
  readonly prompt: string
  /** Qualified `provider/model` key, or a raw id when unambiguous. */
  readonly model?: string
  readonly provider?: string
  readonly size?: string
  readonly ratio?: string
  readonly referenceImages?: readonly string[]
}

/** The video-generation argument shape the model supplies. */
export interface VideoArgs {
  readonly prompt: string
  readonly model?: string
  readonly provider?: string
  readonly mode?: string
  readonly size?: string
  readonly ratio?: string
  readonly seconds?: number
  readonly seed?: number
  readonly firstFrame?: string
  readonly lastFrame?: string
  readonly referenceImages?: readonly string[]
}

/** Read the live catalog; a getter so a settings save applies without a remount. */
export type ModelsAccessor = () => readonly ModelSpec[]

/** De-duplicate a list of scalar option values, preserving catalog order. */
function unionOptions<T extends string | number>(values: readonly T[]): T[] {
  return [...new Set(values)]
}

/** The selectable value of one model in a tool schema. */
function optionOf(model: ModelSpec): string {
  return model.key ?? model.id
}

/** Resolve the model a tool call names, accepting a qualified key or a raw id. */
export function resolveToolModel(
  models: readonly ModelSpec[],
  kind: 'image' | 'video',
  requested: string | undefined,
  provider: string | undefined,
): ModelSpec {
  const candidates = models.filter((model) => model.kind === kind && (provider === undefined || model.providerId === provider || model.providerId === undefined))
  if (candidates.length === 0) {
    throw new StudioError('invalid-model', `没有可用的${kind === 'image' ? '图片' : '视频'}模型，请先配置供应商或在设置中启用模型。`)
  }
  const options = candidates.map(optionOf)
  if (requested === undefined || requested === '') return candidates[0] as ModelSpec
  const exact = candidates.find((model) => optionOf(model) === requested)
  if (exact !== undefined) return exact
  const byId = candidates.filter((model) => model.id === requested)
  if (byId.length === 1) return byId[0] as ModelSpec
  if (byId.length > 1) {
    throw new StudioError('invalid-model', `模型 id ${requested} 在多个供应商里都存在；请用 provider/model 指定。可用：${byId.map(optionOf).join(' / ')}`)
  }
  throw new StudioError('invalid-model', `未知的${kind === 'image' ? '图片' : '视频'}模型：${requested}；可用：${options.join(' / ')}。`)
}

/**
 * Turn loose model arguments into a validated request.
 *
 * Defaults follow the CHOSEN model, not a compiled-in table: a model that ships
 * one resolution must not receive another model's default.
 */
export function imageRequestFrom(args: ImageArgs, models: readonly ModelSpec[]): ImageRequest {
  const spec = resolveToolModel(models, 'image', args.model, args.provider)
  const size = args.size ?? preferredOption(spec.sizes, ['1K', '1024x1024'])
  const ratio = args.ratio ?? preferredOption(spec.ratios, ['1:1'])
  if (!spec.sizes.includes(size)) throw new StudioError('invalid-parameter', `size 只支持 ${spec.sizes.join(' / ')}。`)
  if (!spec.ratios.includes(ratio)) throw new StudioError('invalid-parameter', `ratio 只支持 ${spec.ratios.join(' / ')}。`)
  const references: MediaReference[] = (args.referenceImages ?? []).map((url) => ({ url, kind: 'image' as const }))
  return {
    kind: 'image',
    prompt: args.prompt,
    model: spec.id,
    ...(spec.providerId === undefined ? {} : { provider: spec.providerId }),
    size,
    ratio,
    references,
  }
}

/** Turn loose model arguments into a validated video request. */
export function videoRequestFrom(args: VideoArgs, models: readonly ModelSpec[]): VideoRequest {
  const spec = resolveToolModel(models, 'video', args.model, args.provider)
  const size = args.size ?? preferredOption(spec.sizes, ['720P', '1280x720'])
  const ratio = args.ratio ?? preferredOption(spec.ratios, ['16:9'])
  const seconds = args.seconds ?? preferredSeconds(spec.seconds, [5])
  const mode = args.mode ?? preferredOption(spec.modes, ['text'])
  if (!spec.sizes.includes(size)) throw new StudioError('invalid-parameter', `${spec.id} 的 size 只支持 ${spec.sizes.join(' / ')}。`)
  if (!spec.ratios.includes(ratio)) throw new StudioError('invalid-parameter', `${spec.id} 的 ratio 只支持 ${spec.ratios.join(' / ')}。`)
  if (!spec.modes.includes(mode) && spec.modes.length > 0) throw new StudioError('invalid-parameter', `mode 只支持 ${spec.modes.join(' / ')}。`)
  if (!spec.seconds.includes(seconds)) throw new StudioError('invalid-parameter', `seconds 只支持 ${spec.seconds.join('/')} 秒。`)
  const firstFrame = typeof args.firstFrame === 'string' && args.firstFrame !== '' ? args.firstFrame : undefined
  const lastFrame = typeof args.lastFrame === 'string' && args.lastFrame !== '' ? args.lastFrame : undefined
  const hasFrame = firstFrame !== undefined || lastFrame !== undefined
  const references: MediaReference[] = hasFrame ? [] : (args.referenceImages ?? []).map((url) => ({ url, kind: 'image' as const }))
  return {
    kind: 'video',
    prompt: args.prompt,
    model: spec.id,
    ...(spec.providerId === undefined ? {} : { provider: spec.providerId }),
    mode: hasFrame && mode === 'text' ? 'keyframe' : mode,
    size,
    ratio,
    seconds,
    references,
    ...(firstFrame === undefined ? {} : { firstFrame }),
    ...(lastFrame === undefined ? {} : { lastFrame }),
    ...(args.seed === undefined ? {} : { seed: args.seed }),
  }
}

/** Format one stored generation as the model-facing text envelope. */
export function describeGeneration(generation: Generation): string {
  const lines = [`${generation.kind === 'image' ? 'Image' : 'Video'} generated with ${generation.model}.`]
  if (generation.providerLabel !== undefined) lines.push(`Provider: ${generation.providerLabel}.`)
  if (generation.prompt.trim() !== '') lines.push(`Prompt: ${generation.prompt.trim().slice(0, 500)}`)
  const params = Object.entries(generation.params)
    .filter(([key]) => key !== 'model' && key !== 'provider')
    .map(([key, value]) => `${key}=${String(value)}`)
  if (params.length > 0) lines.push(`Parameters: ${params.join(', ')}`)
  if (generation.asset !== undefined) {
    lines.push(`Stored as ${generation.id} (${generation.asset.mediaType}, ${generation.asset.bytes} bytes).`)
    if (generation.kind === 'video') lines.push('Open it in the Media Studio panel (the sidebar entry) to play or download it.')
  }
  if (generation.durationMs !== undefined) lines.push(`Took ${(generation.durationMs / 1000).toFixed(1)}s.`)
  return lines.join('\n')
}

/** Output schema shared by both generation tools: the stored record plus media facts. */
export const OUTPUT_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  required: ['id', 'kind', 'model', 'prompt', 'mediaType', 'bytes', 'src'],
  properties: {
    id: { type: 'string' },
    kind: { type: 'string', enum: ['image', 'video'] },
    model: { type: 'string' },
    provider: { type: 'string' },
    prompt: { type: 'string' },
    mediaType: { type: 'string' },
    bytes: { type: 'integer' },
    src: { type: 'string' },
    image: {
      type: 'object',
      description: 'Present for image generations: the durable attachment reference.',
    },
  },
}

/** The `media_image` parameter schema for one catalog. */
export function imageParameters(models: readonly ModelSpec[]): Record<string, unknown> {
  const imageModels = models.filter((model) => model.kind === 'image')
  const options = imageModels.map(optionOf)
  const providers = [...new Set(imageModels.map((model) => model.providerId).filter((id): id is string => id !== undefined))]
  const sizes = unionOptions(imageModels.flatMap((model) => model.sizes))
  const ratios = unionOptions(imageModels.flatMap((model) => model.ratios))
  const maxImages = Math.max(0, ...imageModels.map((model) => model.maxImages))
  return {
    type: 'object',
    additionalProperties: false,
    required: ['prompt'],
    properties: {
      prompt: {
        type: 'string',
        description:
          'What to draw. Structure it as subject + scene + style + lighting + composition + quality. For an edit, state what changes and what must stay the same.',
      },
      model: {
        type: 'string',
        description: `Image model as provider/model. Use media_provider_list to discover options. Default ${options[0] ?? ''}.`,
        enum: options,
      },
      ...(providers.length === 0
        ? {}
        : {
            provider: {
              type: 'string',
              description: 'Optional provider id, when model is given as a bare id.',
              enum: providers,
            },
          }),
      size: {
        type: 'string',
        description: `Resolution/size.${sizes.length > 0 ? ` Available: ${sizes.join(' / ')}.` : ''}`,
        enum: sizes,
      },
      ratio: {
        type: 'string',
        description: 'Aspect ratio of the output.',
        enum: ratios,
      },
      referenceImages: {
        type: 'array',
        description: `Up to ${String(maxImages)} publicly reachable HTTPS image URLs, or data: URIs, used as image-to-image input or multi-image composition. Omit for text-to-image.`,
        items: { type: 'string' },
      },
    },
  }
}

/** The `media_video` parameter schema for one catalog. */
export function videoParameters(models: readonly ModelSpec[]): Record<string, unknown> {
  const videoModels = models.filter((model) => model.kind === 'video')
  const options = videoModels.map(optionOf)
  const providers = [...new Set(videoModels.map((model) => model.providerId).filter((id): id is string => id !== undefined))]
  const modes = unionOptions(videoModels.flatMap((model) => model.modes))
  const sizes = unionOptions(videoModels.flatMap((model) => model.sizes))
  const ratios = unionOptions(videoModels.flatMap((model) => model.ratios))
  const seconds = unionOptions(videoModels.flatMap((model) => model.seconds)).sort((a, b) => a - b)
  const maxImages = Math.max(0, ...videoModels.map((model) => model.maxImages))
  return {
    type: 'object',
    additionalProperties: false,
    required: ['prompt'],
    properties: {
      prompt: {
        type: 'string',
        description:
          'What happens in the shot: subject and setting, action, camera language, visual style, sound, and what must stay consistent.',
      },
      model: {
        type: 'string',
        description: `Video model as provider/model. Default ${options[0] ?? ''}.`,
        enum: options,
      },
      ...(providers.length === 0
        ? {}
        : { provider: { type: 'string', description: 'Optional provider id, when model is given as a bare id.', enum: providers } }),
      mode: {
        type: 'string',
        description: 'text = prompt only; image = image-to-video; keyframe = first/last frame; reference = style/motion references.',
        enum: modes,
      },
      size: { type: 'string', description: 'Resolution/size; some models accept only a subset.', enum: sizes },
      ratio: { type: 'string', description: 'Aspect ratio of the output.', enum: ratios },
      seconds: { type: 'integer', description: `Duration in seconds${seconds.length > 0 ? ` (${String(seconds[0])}–${String(seconds[seconds.length - 1])})` : ''}.`, enum: seconds },
      seed: { type: 'integer', description: 'Optional random seed for reproducibility.' },
      firstFrame: { type: 'string', description: 'keyframe/image mode: publicly reachable URL of the first frame.' },
      lastFrame: { type: 'string', description: 'keyframe mode: publicly reachable URL of the last frame.' },
      referenceImages: {
        type: 'array',
        description: `reference/image mode: up to ${String(maxImages)} public HTTPS image URLs.`,
        items: { type: 'string' },
      },
    },
  }
}

/** One registration returned by {@link registerAgentTools}. */
export type Disposer = () => void

/** Options for {@link registerAgentTools}. */
export interface RegisterOptions {
  /** Register the deprecated `agnes_*` aliases (default true for 0.9). */
  readonly legacyAliases?: boolean
  /** Register the provider configuration tools (default true). */
  readonly providerTools?: boolean
}

/** Build the image tool definition under one name. */
function imageDefinition(
  name: string,
  models: readonly ModelSpec[],
  runtime: StudioRuntime,
  attachments: () => Attachments | undefined,
  deprecated: boolean,
): ToolDefinition {
  return {
    name,
    description: deprecated
      ? 'Deprecated alias of media_image; use media_image instead.'
      : 'Generate an image with a configured media provider and show it in this conversation. Use it whenever the user asks for a picture, illustration, poster, product shot, icon, concept art, or an edit of an existing image. Use media_provider_list to discover providers and models. The result is stored and rendered inline.',
    parameters: imageParameters(models),
    output: {
      schema: OUTPUT_SCHEMA,
      render(_args, value) {
        const data = (value ?? {}) as Record<string, unknown>
        const text = describeGeneration({
          id: String(data['id'] ?? ''),
          kind: 'image',
          status: 'succeeded',
          model: String(data['model'] ?? ''),
          ...(typeof data['provider'] === 'string' ? { provider: data['provider'] } : {}),
          prompt: String(data['prompt'] ?? ''),
          params: {},
          createdAt: new Date().toISOString(),
          asset: {
            src: String(data['src'] ?? ''),
            mediaType: String(data['mediaType'] ?? 'image/png'),
            bytes: Number(data['bytes'] ?? 0),
          },
        })
        const attachment = data['image']
        if (attachment !== undefined && attachment !== null) return [{ type: 'text', text }, { type: 'image', attachment }]
        return [{ type: 'text', text }]
      },
    },
    timeoutMs: 380_000,
    isConcurrencySafe: () => true,
    async execute(raw, execution) {
      execution.signal.throwIfAborted()
      const args = (raw ?? {}) as ImageArgs
      const request = imageRequestFrom(args, runtime.models())
      const generation = await runtime.generate(request, { signal: execution.signal })
      if (generation.asset === undefined) throw new StudioError('internal', '图片已生成但没有保存结果。')
      const store = attachments()
      let imageRef: unknown
      if (store !== undefined) {
        const media = await runtime.readMedia(generation.id)
        if (media !== undefined) {
          imageRef = await store.saveImage({
            data: media.bytes,
            mediaType: media.mediaType,
            name: `media-${generation.id}${extensionFor(media.mediaType)}`,
          })
        }
      }
      return {
        id: generation.id,
        kind: 'image',
        model: generation.model,
        ...(generation.provider === undefined ? {} : { provider: generation.provider }),
        prompt: generation.prompt,
        mediaType: generation.asset.mediaType,
        bytes: generation.asset.bytes,
        src: generation.asset.src,
        ...(imageRef === undefined ? {} : { image: imageRef }),
      }
    },
  }
}

/** Build the video tool definition under one name. */
function videoDefinition(name: string, models: readonly ModelSpec[], runtime: StudioRuntime, deprecated: boolean): ToolDefinition {
  return {
    name,
    description: deprecated
      ? 'Deprecated alias of media_video; use media_video instead.'
      : 'Generate a short video with a configured media provider and store it in Media Studio. Use it when the user asks for a video, animation, or a moving shot. Supports text-to-video, first/last-frame control and reference images where the chosen model allows it. Generation is asynchronous and can take minutes.',
    parameters: videoParameters(models),
    output: {
      schema: OUTPUT_SCHEMA,
      render(_args, value) {
        const data = (value ?? {}) as Record<string, unknown>
        return [
          {
            type: 'text',
            text: describeGeneration({
              id: String(data['id'] ?? ''),
              kind: 'video',
              status: 'succeeded',
              model: String(data['model'] ?? ''),
              ...(typeof data['provider'] === 'string' ? { provider: data['provider'] } : {}),
              prompt: String(data['prompt'] ?? ''),
              params: {},
              createdAt: new Date().toISOString(),
              asset: {
                src: String(data['src'] ?? ''),
                mediaType: String(data['mediaType'] ?? 'video/mp4'),
                bytes: Number(data['bytes'] ?? 0),
              },
            }),
          },
        ]
      },
    },
    timeoutMs: 920_000,
    isConcurrencySafe: () => false,
    async execute(raw, execution) {
      execution.signal.throwIfAborted()
      const args = (raw ?? {}) as VideoArgs
      const request = videoRequestFrom(args, runtime.models())
      const generation = await runtime.generate(request, { signal: execution.signal })
      if (generation.asset === undefined) throw new StudioError('internal', '视频已生成但没有保存结果。')
      return {
        id: generation.id,
        kind: 'video',
        model: generation.model,
        ...(generation.provider === undefined ? {} : { provider: generation.provider }),
        prompt: generation.prompt,
        mediaType: generation.asset.mediaType,
        bytes: generation.asset.bytes,
        src: generation.asset.src,
      }
    },
  }
}

// ── Provider configuration tools ────────────────────────────────────────────
// These are deliberately a small surface: list, save (create/update + key +
// defaults), remove, test. Secrets go IN (write-only) and never come out.

/** Masked provider summary, safe for a tool result. */
function providerSummary(view: ProviderView): Record<string, unknown> {
  return {
    id: view.config.id,
    label: view.config.label,
    driver: view.config.driver,
    enabled: view.config.enabled,
    baseUrl: view.config.baseUrl,
    apiKeyEnv: view.config.apiKeyEnv,
    ...(view.config.secretKeyEnv === '' ? {} : { secretKeyEnv: view.config.secretKeyEnv }),
    keys: keySummary(view.keys),
    models: view.models.map((model) => ({
      key: model.key ?? modelKey(view.config.id, model.id),
      id: model.id,
      kind: model.kind,
      label: model.label,
      sizes: model.sizes,
      ratios: model.ratios,
      ...(model.kind === 'video' ? { modes: model.modes, seconds: model.seconds } : {}),
    })),
    ...(view.status === undefined ? {} : { status: view.status }),
  }
}

/** Key state as a tool result may show it: presence/source only. */
function keySummary(keys: ProviderKeyStatuses): Record<string, unknown> {
  const one = (status: ProviderKeyStatuses['apiKey']): Record<string, unknown> => ({
    configured: status.configured,
    writable: status.writable,
    ...(status.source === undefined ? {} : { source: status.source }),
  })
  return { apiKey: one(keys.apiKey), ...(keys.secretKey === undefined ? {} : { secretKey: one(keys.secretKey) }) }
}

/** The args `media_provider_save` accepts. */
interface ProviderSaveArgs {
  readonly id: string
  readonly label?: string
  readonly driver?: string
  readonly baseUrl?: string
  readonly enabled?: boolean
  readonly apiKeyEnv?: string
  readonly secretKeyEnv?: string
  readonly authType?: string
  readonly headerName?: string
  readonly headerPrefix?: string
  readonly queryParam?: string
  readonly allowPrivate?: boolean
  readonly headers?: string
  readonly params?: string
  readonly timeoutMs?: number
  readonly models?: readonly Record<string, unknown>[]
  /** Write-only secret; never returned. Empty string clears it. */
  readonly apiKey?: string
  /** Write-only second secret (JWT drivers); empty string clears it. */
  readonly secretKey?: string
  readonly makeDefaultFor?: readonly ('image' | 'video')[]
}

/** Merge one optional field only when the argument supplied it. */
function mergeDefined(target: Record<string, unknown>, source: Record<string, unknown>, fields: readonly string[]): void {
  for (const field of fields) {
    const value = source[field]
    if (value !== undefined) target[field] = value
  }
}

/** Register the provider configuration tools. */
function registerProviderTools(ctx: Context, runtime: StudioRuntime): Disposer[] {
  const tools = service<Tools>(ctx, 'tools')
  if (tools === undefined) return []
  const disposers: Disposer[] = []

  disposers.push(
    tools.register({
      name: 'media_provider_list',
      description:
        'List the media providers this studio can use, their models, and whether each API key is configured (never the key value). Call this before configuring or troubleshooting a provider.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: { includeDisabled: { type: 'boolean', description: 'Include providers that are switched off.' } },
      },
      output: {
        schema: { type: 'object', additionalProperties: true },
        render(_args, value) {
          return [{ type: 'text', text: JSON.stringify(value, null, 2) }]
        },
      },
      timeoutMs: 30_000,
      isConcurrencySafe: () => true,
      async execute(raw) {
        const args = (raw ?? {}) as { includeDisabled?: boolean }
        const config = await runtime.providersConfig()
        const providers = config.providers.filter((view) => args.includeDisabled === true || view.config.enabled)
        return {
          writable: config.writable,
          ...(config.writeError === undefined ? {} : { writeError: config.writeError }),
          defaults: config.defaults,
          providers: providers.map(providerSummary),
          drivers: config.drivers.map((driver) => ({
            id: driver.id,
            label: driver.label,
            kinds: driver.kinds,
            defaultBaseUrl: driver.defaultBaseUrl,
            auth: driver.auth,
            defaultModels: driver.defaultModels.map((model) => ({ id: model.id, kind: model.kind, label: model.label })),
          })),
          hint: 'Keys are credential references; set apiKeyEnv (e.g. ARK_API_KEY) and export it, or pass apiKey once to store it.',
        }
      },
    }),
  )

  disposers.push(
    tools.register({
      name: 'media_provider_save',
      description:
        'Create or update one media provider: driver, base URL, models, credential reference names, and optionally the API key itself (write-only). Use media_provider_list first to see drivers and existing config. `models` replaces the provider model list; omit it to keep the current list. makeDefaultFor sets the default image/video model to this provider\'s first model of that kind.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['id'],
        properties: {
          id: { type: 'string', description: 'Provider id: lowercase letters/digits/hyphens, 2-32 chars.' },
          driver: { type: 'string', description: 'Driver id from media_provider_list (required for a new provider).' },
          label: { type: 'string', description: 'Display name.' },
          baseUrl: { type: 'string', description: 'Endpoint override; omit to use the driver default.' },
          enabled: { type: 'boolean' },
          apiKeyEnv: { type: 'string', description: 'Credential reference name for the API key (e.g. ARK_API_KEY). Empty derives one from the id.' },
          secretKeyEnv: { type: 'string', description: 'Credential reference for a second secret (JWT drivers only).' },
          authType: { type: 'string', enum: [...PROVIDER_AUTH_KINDS] },
          headerName: { type: 'string' },
          headerPrefix: { type: 'string' },
          queryParam: { type: 'string' },
          allowPrivate: { type: 'boolean', description: 'Allow http:// and private-network base URLs (local servers).' },
          headers: { type: 'string', description: 'JSON object of extra static headers.' },
          params: { type: 'string', description: 'JSON object of driver-specific parameters.' },
          timeoutMs: { type: 'integer', description: 'Per-provider timeout; 0 uses the driver default.' },
          models: {
            type: 'array',
            description: 'Complete model list for this provider. Each item needs id + kind.',
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['id', 'kind'],
              properties: {
                id: { type: 'string' },
                kind: { type: 'string', enum: ['image', 'video'] },
                label: { type: 'string' },
                note: { type: 'string' },
                sizes: { type: 'array', items: { type: 'string' } },
                ratios: { type: 'array', items: { type: 'string' } },
                modes: { type: 'array', items: { type: 'string' } },
                seconds: { type: 'array', items: { type: 'integer' } },
                maxImages: { type: 'integer' },
                supportsVideoReference: { type: 'boolean' },
                supportsAudioReference: { type: 'boolean' },
                extra: { type: 'string', description: 'JSON object of extra request fields.' },
              },
            },
          },
          apiKey: { type: 'string', description: 'Write-only API key. Prefer apiKeyEnv + an exported environment variable: a key sent in chat is in the conversation record.' },
          secretKey: { type: 'string', description: 'Write-only second secret (JWT drivers).' },
          makeDefaultFor: { type: 'array', items: { type: 'string', enum: ['image', 'video'] }, description: 'Make this provider the default for these capabilities.' },
        },
      },
      output: {
        schema: { type: 'object', additionalProperties: true },
        render(_args, value) {
          return [{ type: 'text', text: JSON.stringify(value, null, 2) }]
        },
      },
      timeoutMs: 60_000,
      isConcurrencySafe: () => false,
      async execute(raw) {
        const args = (raw ?? {}) as ProviderSaveArgs
        const config = await runtime.providersConfig()
        const existing = config.providers.find((view) => view.config.id === args.id)?.config
        const driverId = args.driver ?? existing?.driver
        const driver = driverId === undefined ? undefined : config.drivers.find((entry) => entry.id === driverId)
        if (driver === undefined) {
          throw new StudioError('driver-unknown', `未知驱动 ${String(driverId ?? '')}；可用：${config.drivers.map((entry) => entry.id).join(' / ')}。`)
        }
        const base: ProviderConfig = existing ?? emptyProviderConfig(driver, args.id)
        const patch: Record<string, unknown> = {}
        mergeDefined(patch, raw as Record<string, unknown>, [
          'label',
          'driver',
          'baseUrl',
          'enabled',
          'apiKeyEnv',
          'secretKeyEnv',
          'authType',
          'headerName',
          'headerPrefix',
          'queryParam',
          'allowPrivate',
          'headers',
          'params',
          'timeoutMs',
        ])
        let models = base.models
        if (args.models !== undefined) {
          const normalized = args.models
            .map((entry) => normalizeProviderModelConfig(entry as never))
            .filter((model): model is NonNullable<ReturnType<typeof normalizeProviderModelConfig>> => model !== undefined)
          if (normalized.length === 0) throw new StudioError('invalid-parameter', 'models 不能为空；要使用驱动默认模型请省略 models。')
          models = normalized
        }
        const next: ProviderConfig = { ...base, ...(patch as Partial<ProviderConfig>), models }
        const list = config.providers.map((view) => view.config).filter((entry) => entry.id !== args.id)
        list.push(next)
        const defaults = {
          image: config.defaults.image,
          video: config.defaults.video,
        }
        const warnings: string[] = []
        const normalizedModels = normalizeProviderModels(next.models, { id: next.id, label: next.label })
        for (const kind of args.makeDefaultFor ?? []) {
          const spec = normalizedModels.find((model) => model.kind === kind)
          if (spec === undefined) {
            warnings.push(`供应商 ${args.id} 没有 ${kind} 模型，默认模型未改变。`)
            continue
          }
          defaults[kind] = spec.key ?? modelKey(args.id, spec.id)
        }
        let saved = await runtime.saveProviders(list, defaults)
        let keys: ProviderKeyStatuses | undefined
        if (args.apiKey !== undefined) {
          saved = await runtime.setProviderKey(args.id, 'apiKey', args.apiKey.trim() === '' ? null : args.apiKey)
          warnings.push('API Key 已写入凭据库；不会再回显。它已出现在本次对话里，如需更安全请改用环境变量。')
        }
        if (args.secretKey !== undefined) {
          saved = await runtime.setProviderKey(args.id, 'secretKey', args.secretKey.trim() === '' ? null : args.secretKey)
        }
        const view = saved.providers.find((entry) => entry.config.id === args.id)
        keys = view?.keys
        return {
          ok: true,
          provider: view === undefined ? { id: args.id } : providerSummary(view),
          ...(keys === undefined ? {} : { keyState: keySummary(keys) }),
          defaults: saved.defaults,
          writable: saved.writable,
          ...(warnings.length === 0 ? {} : { warnings }),
          next: 'Call media_provider_test with id and live=true to verify the endpoint, then generate with media_image/media_video.',
        }
      },
    }),
  )

  disposers.push(
    tools.register({
      name: 'media_provider_remove',
      description: 'Delete one configured media provider. Its generated history is kept; models that used it stop being selectable.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['id'],
        properties: { id: { type: 'string' } },
      },
      output: {
        schema: { type: 'object', additionalProperties: true },
        render(_args, value) {
          return [{ type: 'text', text: JSON.stringify(value, null, 2) }]
        },
      },
      timeoutMs: 30_000,
      isConcurrencySafe: () => false,
      async execute(raw) {
        const args = (raw ?? {}) as { id: string }
        const saved = await runtime.removeProvider(args.id)
        return { ok: true, defaults: saved.defaults, providers: saved.providers.map(providerSummary) }
      },
    }),
  )

  disposers.push(
    tools.register({
      name: 'media_provider_test',
      description:
        'Validate one provider configuration, check whether its key is resolvable, and with live=true probe the actual endpoint. Never returns the key. Use it after media_provider_save.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['id'],
        properties: {
          id: { type: 'string' },
          live: { type: 'boolean', description: 'Also call the provider (may consume quota on some vendors).' },
        },
      },
      output: {
        schema: { type: 'object', additionalProperties: true },
        render(_args, value) {
          return [{ type: 'text', text: JSON.stringify(value, null, 2) }]
        },
      },
      timeoutMs: 120_000,
      isConcurrencySafe: () => true,
      async execute(raw) {
        const args = (raw ?? {}) as { id: string; live?: boolean }
        return runtime.testProvider(args.id, args.live === true ? { live: true } : {})
      },
    }),
  )

  return disposers
}

/**
 * Register every tool for the CURRENT catalog.
 *
 * Returns a disposer instead of registering through `ctx.effect`, because a
 * volatile provider/model change must swap the schemas mid-flight while the
 * plugin keeps running.
 */
export function registerAgentTools(
  ctx: Context,
  runtime: StudioRuntime,
  attachments: () => Attachments | undefined,
  models: ModelsAccessor = () => runtime.models(),
  options: RegisterOptions = {},
): Disposer {
  const tools = service<Tools>(ctx, 'tools')
  if (!tools) return () => undefined
  const catalog = models()
  const imageModels = catalog.filter((model) => model.kind === 'image')
  const videoModels = catalog.filter((model) => model.kind === 'video')
  const disposers: Disposer[] = []

  if (imageModels.length > 0) {
    disposers.push(tools.register(imageDefinition('media_image', catalog, runtime, attachments, false)))
    if (options.legacyAliases !== false) disposers.push(tools.register(imageDefinition('agnes_image', catalog, runtime, attachments, true)))
  }
  if (videoModels.length > 0) {
    disposers.push(tools.register(videoDefinition('media_video', catalog, runtime, false)))
    if (options.legacyAliases !== false) disposers.push(tools.register(videoDefinition('agnes_video', catalog, runtime, true)))
  }
  if (options.providerTools !== false) disposers.push(...registerProviderTools(ctx, runtime))

  return () => {
    for (const dispose of [...disposers].reverse()) {
      try {
        dispose()
      } catch {
        // A registry that already dropped this definition is the desired state.
      }
    }
  }
}

/** File extension for an attachment display name. */
function extensionFor(mediaType: string): string {
  switch (mediaType) {
    case 'image/png':
      return '.png'
    case 'image/jpeg':
      return '.jpg'
    case 'image/webp':
      return '.webp'
    case 'image/gif':
      return '.gif'
    default:
      return '.png'
  }
}

/** Re-export for callers that import the default id from here. */
export { DEFAULT_PROVIDER_ID }
