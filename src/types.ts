/**
 * Shared contract between the Host half, the Client half and the model tools.
 *
 * Everything here is lossless JSON: no Host objects, functions, Buffers or live
 * Session values cross the wire. The Client half imports this module too, so it
 * must stay free of Node built-ins and of any Host-only import.
 *
 * The parameter tables are the single source of truth for what each Agnes model
 * actually accepts. They are transcribed from the live model documentation and
 * verified against the live API (see docs/DETAIL.md, "Verified model matrix"):
 * the dashboard renders its controls from these tables and the Host rejects an
 * unsupported combination before a request is sent, so the UI can never offer a
 * value the API would answer with HTTP 400.
 */

/** Model family: the two capabilities this plugin exposes. */
export type MediaKind = 'image' | 'video'

/**
 * Parameter value types are open strings/numbers, not closed unions.
 *
 * The model catalog is user-configurable (see {@link ModelConfig}), so a size,
 * ratio, mode or duration is only "known" once the active model list is read.
 * The exported constants below are the SHIPPED defaults; the Host validates a
 * request against the model list that is live at call time.
 */
export type ImageSize = string
export type ImageRatio = string
export type VideoRatio = string
export type VideoSize = string
export type VideoMode = string
export type VideoSeconds = number

/** Output-resolution tiers shipped by the image models. */
export const IMAGE_SIZES: readonly string[] = ['1K', '2K', '3K', '4K']

/** Aspect ratios shipped by the image models. */
export const IMAGE_RATIOS: readonly string[] = ['1:1', '3:4', '4:3', '16:9', '9:16', '2:3', '3:2', '21:9']

/** Aspect ratios shipped by the video models. */
export const VIDEO_RATIOS: readonly string[] = ['21:9', '16:9', '4:3', '1:1', '3:4', '9:16']

/** Resolution tiers shipped by `agnes-video-2.5` (Flash is fixed to 720P). */
export const VIDEO_SIZES: readonly string[] = ['720P', '1080P', '1K', '2K']

/** Video generation modes; each one accepts a different media set. */
export const VIDEO_MODES: readonly string[] = ['text', 'keyframe', 'reference']

/** Allowed output durations, in seconds (the API takes these as strings). */
export const VIDEO_SECONDS: readonly number[] = [4, 5, 6, 7, 8, 9, 10, 11, 12]

/** One model's declared capabilities, used by both halves. */
export interface ModelSpec {
  /** Exact model id sent to the API. */
  readonly id: string
  /**
   * Owning provider id.
   *
   * Absent on the shipped legacy catalog (which belongs to the implicit `agnes`
   * provider) and on records written before providers existed; the provider
   * catalog fills it for everything the dashboard renders.
   */
  readonly providerId?: string
  /** Display name of the owning provider, snapshotted for the picker. */
  readonly providerLabel?: string
  /** `providerId/modelId`, the value the dashboard and the tools select. */
  readonly key?: string
  /** Parsed model-level extra request fields, merged by the driver. */
  readonly extra?: Readonly<Record<string, unknown>>
  /** Which capability this model provides. */
  readonly kind: MediaKind
  /** Display name for the dashboard. */
  readonly label: string
  /** One-line capability summary shown as a hint. */
  readonly note: string
  /** Accepted resolution tiers. */
  readonly sizes: readonly string[]
  /** Accepted aspect ratios. */
  readonly ratios: readonly string[]
  /** Accepted generation modes; image models have none (always text/img2img). */
  readonly modes: readonly VideoMode[]
  /** Accepted durations in seconds; empty for image models. */
  readonly seconds: readonly number[]
  /** Maximum reference images accepted in one request. */
  readonly maxImages: number
  /** Whether a reference video is accepted. */
  readonly supportsVideoReference: boolean
  /** Whether reference audio is accepted. */
  readonly supportsAudioReference: boolean
}

/**
 * The shipped model matrix, used when the user has not configured a custom list.
 *
 * Image: 2.0 / 2.1 / 2.5 Flash share one integration contract (tier `size` plus
 * `ratio`, or a legacy exact `WxH`); 2.5 is the strongest and the default.
 * Video: 2.5 accepts 720P/1080P/1K/2K with up to 8 images, 3 audios and one
 * reference video; 2.5 Flash is fixed to 720P with up to 5 images and 3 audios
 * and refuses reference videos. Verified against the live API on 2026-11-11.
 */
export const BUILTIN_MODELS: readonly ModelSpec[] = [
  {
    id: 'agnes-image-2.5-flash',
    kind: 'image',
    label: 'Agnes Image 2.5 Flash',
    note: '最新一代图像模型：复杂构图、高信息密度细节，兼容 2.1 的全部参数。',
    sizes: IMAGE_SIZES,
    ratios: IMAGE_RATIOS,
    modes: [],
    seconds: [],
    maxImages: 8,
    supportsVideoReference: false,
    supportsAudioReference: false,
  },
  {
    id: 'agnes-image-2.1-flash',
    kind: 'image',
    label: 'Agnes Image 2.1 Flash',
    note: '上一代图像模型：语义对齐与多图合成稳定，参数与 2.5 一致。',
    sizes: IMAGE_SIZES,
    ratios: IMAGE_RATIOS,
    modes: [],
    seconds: [],
    maxImages: 8,
    supportsVideoReference: false,
    supportsAudioReference: false,
  },
  {
    id: 'agnes-image-2.0-flash',
    kind: 'image',
    label: 'Agnes Image 2.0 Flash',
    note: '快速图像模型：适合高频出图与快速试稿，参数与 2.1 一致。',
    sizes: IMAGE_SIZES,
    ratios: IMAGE_RATIOS,
    modes: [],
    seconds: [],
    maxImages: 8,
    supportsVideoReference: false,
    supportsAudioReference: false,
  },
  {
    id: 'agnes-video-2.5',
    kind: 'video',
    label: 'Agnes Video 2.5',
    note: '视频主力模型：720P/1080P/1K/2K，支持首尾帧、最多 8 张参考图与参考视频。',
    sizes: VIDEO_SIZES,
    ratios: VIDEO_RATIOS,
    modes: VIDEO_MODES,
    seconds: VIDEO_SECONDS,
    maxImages: 8,
    supportsVideoReference: true,
    supportsAudioReference: true,
  },
  {
    id: 'agnes-video-2.5-flash',
    kind: 'video',
    label: 'Agnes Video 2.5 Flash',
    note: '视频快速模型：固定 720P，最多 5 张参考图与 3 段音频，不支持参考视频。',
    sizes: ['720P'],
    ratios: VIDEO_RATIOS,
    modes: VIDEO_MODES,
    seconds: VIDEO_SECONDS,
    maxImages: 5,
    supportsVideoReference: false,
    supportsAudioReference: true,
  },
] as const

/**
 * One model entry as the user writes it in DSH settings.
 *
 * This is the wire/config shape: every field is required so a saved list is
 * self-describing, while the Config schema fills defaults for a hand-written
 * `cordis.patch.yml` row that only names `id` and `kind`.
 *
 * The empty catalog (`[]`) means "use {@link BUILTIN_MODELS}". That sentinel is
 * what makes Reset a single, lossless write instead of a copy of today's
 * defaults that would silently freeze on an upgrade.
 */
export interface ModelConfig {
  /** Exact model id sent to the API. */
  readonly id: string
  readonly kind: MediaKind
  readonly label: string
  readonly note: string
  readonly sizes: readonly string[]
  readonly ratios: readonly string[]
  readonly modes: readonly string[]
  readonly seconds: readonly number[]
  readonly maxImages: number
  readonly supportsVideoReference: boolean
  readonly supportsAudioReference: boolean
}

/** Upper bound on a configured catalog; a settings page typo must not explode the UI. */
export const MAX_CONFIGURED_MODELS = 50

/** The largest reference-image count any model may declare. */
export const MAX_MODEL_IMAGES = 12

/**
 * Upper bound on one bulk delete.
 *
 * Matches the largest `historyLimit` the config accepts (1000), so "select all"
 * can never exceed the fence: the panel's whole gallery is at most that many
 * records.
 */
export const MAX_DELETE_IDS = 1000

/** De-duplicate a list of strings, dropping blanks and preserving order. */
function uniqueStrings(values: readonly unknown[] | undefined): string[] {
  if (!Array.isArray(values)) return []
  const seen = new Set<string>()
  const result: string[] = []
  for (const value of values) {
    if (typeof value !== 'string') continue
    const trimmed = value.trim()
    if (trimmed === '' || seen.has(trimmed)) continue
    seen.add(trimmed)
    result.push(trimmed)
  }
  return result
}

/** De-duplicate a list of integer seconds, dropping non-positive/non-integer entries. */
function uniqueSeconds(values: readonly unknown[] | undefined): number[] {
  if (!Array.isArray(values)) return []
  const seen = new Set<number>()
  const result: number[] = []
  for (const value of values) {
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 60) continue
    if (seen.has(value)) continue
    seen.add(value)
    result.push(value)
  }
  return result.sort((a, b) => a - b)
}

/** Default capability fields for one kind, used to fill an incomplete entry. */
function capabilityDefaults(kind: MediaKind): Pick<ModelSpec, 'sizes' | 'ratios' | 'modes' | 'seconds' | 'maxImages' | 'supportsVideoReference' | 'supportsAudioReference'> {
  return kind === 'image'
    ? {
        sizes: IMAGE_SIZES,
        ratios: IMAGE_RATIOS,
        modes: [],
        seconds: [],
        maxImages: 8,
        supportsVideoReference: false,
        supportsAudioReference: false,
      }
    : {
        sizes: VIDEO_SIZES,
        ratios: VIDEO_RATIOS,
        modes: VIDEO_MODES,
        seconds: VIDEO_SECONDS,
        maxImages: 8,
        supportsVideoReference: true,
        supportsAudioReference: true,
      }
}

/**
 * Turn a user-configured catalog into the model specs the plugin runs on.
 *
 * The Config schema already rejects malformed input (missing id, unknown kind),
 * but a catalog can still be *semantically* incomplete — a video entry with no
 * duration, an empty size list — and that must not reach the API as an
 * unbounded request. Missing capability fields therefore fall back to the kind's
 * shipped defaults, an empty list means "shipped models", and duplicate ids keep
 * the first occurrence.
 *
 * Never throws: a runtime read of a config that validated earlier must not be
 * able to brick a request path. Callers that save user input validate it first
 * with {@link modelConfigToSpecs} and reject the invalid entry with a message.
 */
export function normalizeModels(input: readonly Partial<ModelConfig>[] | null | undefined): readonly ModelSpec[] {
  if (!Array.isArray(input) || input.length === 0) return BUILTIN_MODELS
  const seen = new Set<string>()
  const models: ModelSpec[] = []
  for (const entry of input.slice(0, MAX_CONFIGURED_MODELS)) {
    if (entry === null || typeof entry !== 'object') continue
    const id = typeof entry.id === 'string' ? entry.id.trim() : ''
    const kind = entry.kind === 'video' ? 'video' : entry.kind === 'image' ? 'image' : undefined
    if (id === '' || kind === undefined || seen.has(id)) continue
    seen.add(id)
    const defaults = capabilityDefaults(kind)
    const sizes = uniqueStrings(entry.sizes)
    const ratios = uniqueStrings(entry.ratios)
    const modes = kind === 'video' ? uniqueStrings(entry.modes) : []
    const seconds = kind === 'video' ? uniqueSeconds(entry.seconds) : []
    const maxImages = typeof entry.maxImages === 'number' && Number.isFinite(entry.maxImages)
      ? Math.min(MAX_MODEL_IMAGES, Math.max(0, Math.floor(entry.maxImages)))
      : defaults.maxImages
    models.push({
      id,
      kind,
      label: typeof entry.label === 'string' && entry.label.trim() !== '' ? entry.label.trim() : id,
      note: typeof entry.note === 'string' ? entry.note.trim() : '',
      sizes: sizes.length > 0 ? sizes : defaults.sizes,
      ratios: ratios.length > 0 ? ratios : defaults.ratios,
      modes: kind === 'video' ? (modes.length > 0 ? modes : defaults.modes) : [],
      seconds: kind === 'video' ? (seconds.length > 0 ? seconds : defaults.seconds) : [],
      maxImages,
      supportsVideoReference: kind === 'video' ? (entry.supportsVideoReference ?? defaults.supportsVideoReference) : false,
      supportsAudioReference: kind === 'video' ? (entry.supportsAudioReference ?? defaults.supportsAudioReference) : false,
    })
  }
  // A catalog whose every entry was unusable degrades to the shipped list rather
  // than to a plugin with no models at all.
  return models.length > 0 ? models : BUILTIN_MODELS
}

/**
 * Validate one configured entry and resolve it to a spec, or throw.
 *
 * Used where the user's input must fail loudly (saving settings) instead of
 * being silently repaired by {@link normalizeModels}. Returns the spec plus a
 * human message naming the exact problem, so the settings page can show it.
 */
export function modelConfigToSpecs(input: readonly Partial<ModelConfig>[]): { models: readonly ModelSpec[]; errors: string[] } {
  const errors: string[] = []
  if (input.length > MAX_CONFIGURED_MODELS) errors.push(`最多 ${MAX_CONFIGURED_MODELS} 个模型。`)
  const seen = new Set<string>()
  for (const [index, entry] of input.entries()) {
    const id = typeof entry?.id === 'string' ? entry.id.trim() : ''
    if (id === '') errors.push(`第 ${index + 1} 个模型缺少 id。`)
    else if (seen.has(id)) errors.push(`模型 id 重复：${id}`)
    else seen.add(id)
    if (entry?.kind !== 'image' && entry?.kind !== 'video') errors.push(`${id === '' ? `第 ${index + 1} 个模型` : id} 的类型必须是 image 或 video。`)
    if (entry?.kind === 'video') {
      if (uniqueSeconds(entry.seconds).length === 0) errors.push(`${id} 需要至少一个时长（秒）。`)
      if (uniqueStrings(entry.modes).length === 0) errors.push(`${id} 需要至少一个模式。`)
    }
    if (uniqueStrings(entry?.sizes).length === 0) errors.push(`${id} 需要至少一个分辨率。`)
    if (uniqueStrings(entry?.ratios).length === 0) errors.push(`${id} 需要至少一个比例。`)
  }
  return { models: normalizeModels(input), errors }
}

/** Models for one capability from an explicit catalog, preserving order. */
export function modelsFor(models: readonly ModelSpec[], kind: MediaKind): readonly ModelSpec[] {
  return models.filter((model) => model.kind === kind)
}

/** Look one model up by its exact id in an explicit catalog. */
export function findModel(models: readonly ModelSpec[], id: string): ModelSpec | undefined {
  return models.find((model) => model.id === id)
}

/** The default model for a capability (the first of that kind), or undefined. */
export function defaultModelFor(models: readonly ModelSpec[], kind: MediaKind): ModelSpec | undefined {
  return modelsFor(models, kind)[0]
}

/**
 * Pick the nicest default out of a model's declared options.
 *
 * A model's first declaration is not necessarily a good default (the shipped
 * video model lists 21:9 before 16:9 and 4 s before 5 s). Preference lists make
 * the familiar defaults win when the model supports them, and fall back to the
 * model's own first option — never to a value it does not declare.
 */
export function preferredOption(options: readonly string[], preferred: readonly string[]): string {
  for (const value of preferred) if (options.includes(value)) return value
  return options[0] ?? preferred[0] ?? ''
}

/** The numeric counterpart of {@link preferredOption} for durations. */
export function preferredSeconds(options: readonly number[], preferred: readonly number[]): number {
  for (const value of preferred) if (options.includes(value)) return value
  return options[0] ?? preferred[0] ?? 5
}


/**
 * The image output dimensions for one tier/ratio pair.
 *
 * Mirrors the published dimension table; `undefined` for an unsupported pair.
 * The API may normalize a legacy exact size, so this is the expected size, not
 * a guarantee — the Host records the real dimensions from the downloaded bytes.
 */
export const IMAGE_DIMENSIONS: Readonly<Record<ImageRatio, Readonly<Record<ImageSize, readonly [number, number]>>>> = {
  '1:1': { '1K': [1024, 1024], '2K': [2048, 2048], '3K': [3072, 3072], '4K': [4096, 4096] },
  '3:4': { '1K': [864, 1152], '2K': [1728, 2304], '3K': [2592, 3456], '4K': [3456, 4608] },
  '4:3': { '1K': [1152, 864], '2K': [2304, 1728], '3K': [3456, 2592], '4K': [4608, 3456] },
  '16:9': { '1K': [1312, 736], '2K': [2624, 1472], '3K': [3936, 2208], '4K': [5248, 2944] },
  '9:16': { '1K': [736, 1312], '2K': [1472, 2624], '3K': [2208, 3936], '4K': [2944, 5248] },
  '2:3': { '1K': [832, 1248], '2K': [1664, 2496], '3K': [2496, 3744], '4K': [3328, 4992] },
  '3:2': { '1K': [1248, 832], '2K': [2496, 1664], '3K': [3744, 2496], '4K': [4992, 3328] },
  '21:9': { '1K': [1568, 672], '2K': [3136, 1344], '3K': [4704, 2016], '4K': [6272, 2688] },
}

/** The video output dimensions for one tier/ratio pair. */
export const VIDEO_DIMENSIONS: Readonly<Record<VideoRatio, Readonly<Record<VideoSize, readonly [number, number]>>>> = {
  '21:9': { '720P': [1470, 630], '1080P': [2206, 946], '1K': [1024, 438], '2K': [2940, 1260] },
  '16:9': { '720P': [1280, 720], '1080P': [1920, 1080], '1K': [1024, 576], '2K': [2560, 1440] },
  '4:3': { '720P': [1112, 834], '1080P': [1664, 1248], '1K': [1024, 768], '2K': [2224, 1668] },
  '1:1': { '720P': [960, 960], '1080P': [1440, 1440], '1K': [1024, 1024], '2K': [1920, 1920] },
  '3:4': { '720P': [834, 1112], '1080P': [1248, 1664], '1K': [768, 1024], '2K': [1668, 2224] },
  '9:16': { '720P': [720, 1280], '1080P': [1080, 1920], '1K': [576, 1024], '2K': [1440, 2560] },
}

/** Limits shared by both halves; the Host enforces them, the Client shows them. */
export const LIMITS = {
  /** Maximum prompt length in characters. */
  prompt: 4000,
  /** Maximum reference media items in one request. */
  references: 12,
  /** Image generation timeout (the docs recommend 60–360 s). */
  imageTimeoutMs: 360_000,
  /** Whole video task timeout: queue wait plus generation. */
  videoTimeoutMs: 900_000,
  /** Poll interval while a video task runs. */
  pollIntervalMs: 2000,
  /** Maximum downloaded media size in bytes. */
  maxMediaBytes: 64 * 1024 * 1024,
} as const

/** What a reference is; drives which request field it lands in. */
export type MediaReferenceKind = 'image' | 'video' | 'audio'

/**
 * One reference image/video/audio the user attached.
 *
 * Exactly one locator is set. `url` names a public HTTPS address or a `data:`
 * URI the upstream can read itself; `generationId` names an artifact this plugin
 * already stored, which the Host inlines as a `data:` URI when the request is
 * sent. The second form is what makes "continue editing" possible: the panel
 * only knows the authenticated same-origin media route, and the upstream cannot
 * reach a loopback address, so re-sending a generated picture as a reference has
 * to happen on the Host, from the bytes it already owns.
 */
export interface MediaReference {
  /** Public URL or `data:` URI; absent when `generationId` names a stored artifact. */
  readonly url?: string
  /** What the reference is; drives which request field it lands in. */
  readonly kind: MediaReferenceKind
  /** Stored generation whose artifact becomes the reference. */
  readonly generationId?: string
}

/** Whether a reference points at a stored generation instead of a URL. */
export function isStoredReference(reference: MediaReference): boolean {
  return reference.generationId !== undefined
}

/** An image-generation request as the dashboard and the tool both express it. */
export interface ImageRequest {
  readonly kind: 'image'
  readonly prompt: string
  /** Model id; must be an image model. */
  readonly model: string
  /** Explicit provider id; absent means "resolve from the catalog". */
  readonly provider?: string
  /** Resolution tier. */
  readonly size: ImageSize
  /** Aspect ratio. */
  readonly ratio: ImageRatio
  /** Optional reference images for image-to-image or multi-image composition. */
  readonly references: readonly MediaReference[]
}

/** A video-generation request. */
export interface VideoRequest {
  readonly kind: 'video'
  readonly prompt: string
  /** Model id; must be a video model. */
  readonly model: string
  /** Explicit provider id; absent means "resolve from the catalog". */
  readonly provider?: string
  /** Generation mode; selects which media fields are legal. */
  readonly mode: VideoMode
  /** Resolution tier; Flash accepts only 720P. */
  readonly size: VideoSize
  readonly ratio: VideoRatio
  /** Duration in seconds. */
  readonly seconds: VideoSeconds
  /** Optional seed for reproducibility. */
  readonly seed?: number
  /**
   * The first-frame image for `keyframe` mode.
   *
   * Named slots rather than positional entries in `references`: a request that
   * supplies ONLY a last frame would otherwise collapse to index 0 and be sent
   * as `first_frame`, silently starting the video on the wrong picture.
   */
  readonly firstFrame?: string
  /** The last-frame image for `keyframe` mode. */
  readonly lastFrame?: string
  /** References; `reference` mode uses these as style/content references. */
  readonly references: readonly MediaReference[]
}

/** Either request kind. */
export type GenerationRequest = ImageRequest | VideoRequest

/**
 * Lifecycle of one STORED generation.
 *
 * No `running` member: in-flight state is dashboard memory, and only settled
 * records are persisted, so a `running` value could never be written or read.
 */
export type GenerationStatus = 'succeeded' | 'failed'

/** One generated artifact, ready to render or download. */
export interface GenerationAsset {
  /** Host route path serving the bytes (authenticated, same-origin). */
  readonly src: string
  /** Media type of the stored bytes. */
  readonly mediaType: string
  /** Size in bytes. */
  readonly bytes: number
  /** Pixel dimensions when known (images always; videos when probed). */
  readonly width?: number
  readonly height?: number
}

/** One generation record: the request, its status and its result. */
export interface Generation {
  readonly id: string
  readonly kind: MediaKind
  readonly status: GenerationStatus
  /** The model id used. */
  readonly model: string
  /** The exact prompt submitted. */
  readonly prompt: string
  /** Provider that produced this record, when known. */
  readonly provider?: string
  /** Provider display name at generation time, surviving a later deletion. */
  readonly providerLabel?: string
  /** Driver that produced this record, for diagnostics. */
  readonly driver?: string
  /** Parameters actually sent, for the detail view. */
  readonly params: Record<string, string | number | boolean | null>
  /** ISO timestamp of creation. */
  readonly createdAt: string
  /** ISO timestamp of the terminal state, when reached. */
  readonly finishedAt?: string
  /** Elapsed milliseconds until the terminal state. */
  readonly durationMs?: number
  /** The artifact when the generation succeeded. */
  readonly asset?: GenerationAsset
  /** Stable failure code when the generation failed. */
  readonly errorCode?: string
  /** User-facing failure message when the generation failed. */
  readonly error?: string
  /** True when the failure is worth retrying unchanged (queue full, 5xx). */
  readonly retryable?: boolean
  /**
   * How many attempts this record represents, when continuous retry ran.
   *
   * A normal single attempt leaves this absent (it means exactly one try); an
   * auto-retried record counts every failed try before the one that settled, so
   * a card that is still failing can say "第 3 次尝试失败" instead of looking
   * identical to the first failure.
   */
  readonly attempts?: number
  /** Upstream task id for video generations, useful when reporting a bug. */
  readonly upstreamId?: string
  /**
   * The record this generation was produced FROM, when it continues an earlier
   * result ("继续编辑" seeds the next request with this record's picture).
   *
   * The reference list in `request` already carries the provenance in machine
   * form; this field exists so the gallery can show the lineage without having
   * to inspect and resolve every reference.
   */
  readonly derivedFrom?: string
  /**
   * The exact request that produced this record.
   *
   * Kept so "retry" can resend what THIS card asked for. The `params` field is
   * a flattened summary for display and loses the reference URLs, so rebuilding
   * a request from it would silently drop an image reference or a keyframe.
   * Absent on records written before this field existed.
   */
  readonly request?: GenerationRequest
}

/** Where the API key came from, so the dashboard can explain configuration. */
export type KeySource = 'credential' | 'environment' | 'none'

/**
 * One generation currently running on the Host.
 *
 * The Host owns this, not the panel. A generation outlives the HTTP request that
 * started it (and the React tree that asked for it), so "is something running?"
 * cannot be panel state: leaving the studio and coming back used to lose it
 * entirely, showing an idle form while a video was still rendering.
 */
export interface RunningJob {
  /** The generation id this job will settle into. */
  readonly id: string
  readonly kind: MediaKind
  readonly prompt: string
  readonly model: string
  /** Provider id the job runs against. */
  readonly provider?: string
  /** Provider display name, for the card while the job runs. */
  readonly providerLabel?: string
  /** When the Host started the job. */
  readonly startedAt: string
  /** The record this job replaces on settle, when it is a retry. */
  readonly retryOf?: string
  /**
   * The stored record this job continues ("继续编辑"), when it does.
   *
   * Same provenance the settled record will carry in `derivedFrom`, published
   * early so the gallery can put the in-flight version INTO its stack instead of
   * showing a detached placeholder beside it.
   */
  readonly derivedFrom?: string
  /** 1-based number of the attempt running right now. */
  readonly attempt?: number
  /** Attempts this job will make in total; above 1 only under continuous retry. */
  readonly maxAttempts?: number
  /**
   * ISO time the next attempt starts, while the job waits between tries.
   *
   * Continuous retry is Host-owned, so the panel must be told when the wait ends
   * rather than guessing: absent means "an attempt is running right now".
   */
  readonly nextAttemptAt?: string
}

/** Host capabilities and configuration state the dashboard shows. */
export interface StudioState {
  /** Whether a usable API key is configured. */
  readonly configured: boolean
  /** Which source supplied the key. */
  readonly keySource: KeySource
  /** Base URL in use. */
  readonly baseUrl: string
  /**
   * The catalog the panel actually renders, in dashboard order.
   *
   * Carried in every state answer rather than imported by the Client bundle:
   * the catalog is user-configurable on the Host, so the two halves must agree
   * on one live list. The Client never derives controls from a compiled-in
   * table any more.
   */
  readonly models: readonly ModelSpec[]
  /** Whether the active catalog is a user list instead of the shipped default. */
  readonly modelsCustom: boolean
  /** Providers the panel groups models by; key state is deliberately absent. */
  readonly providers?: readonly ProviderSummary[]
  /** Model ids the upstream catalog reported, when the probe succeeded. */
  readonly upstreamModels: readonly string[]
  /** Whether the upstream model probe failed. */
  readonly upstreamModelsError?: string
  /** Stored generations, newest first. */
  readonly generations: readonly Generation[]
  /** Generations in flight right now, oldest first. */
  readonly running: readonly RunningJob[]
}

/**
 * The configurable catalog, as the Settings page reads and writes it.
 *
 * `writable` reports whether this profile accepts settings writes at all (a
 * headless profile has no settings provider), so the page can disable Save
 * instead of failing after the user edits a list.
 */
export interface ModelsConfig {
  /** The catalog the plugin is running on right now. */
  readonly models: readonly ModelSpec[]
  /** The shipped catalog, offered as the Reset target. */
  readonly builtin: readonly ModelSpec[]
  /** True when a user list is active; false means the shipped catalog. */
  readonly custom: boolean
  /** Whether this profile accepts a settings write. */
  readonly writable: boolean
  /** Why the settings service is unavailable, when it is. */
  readonly writeError?: string
}

/** The Host RPC endpoint name shared by both halves. */
export const ENDPOINT = 'agnes-studio'

/**
 * The panel id shared by the sidebar entry and the `main` slot key.
 *
 * Both halves use one constant so the entry cannot select a panel key that the
 * page never registered, which would leave the centre column blank.
 */
export const PANEL_ID = 'skillre-agnes-studio'

/**
 * The exact Fetch route serving generated media bytes.
 *
 * The id rides in the QUERY STRING, not as a trailing path segment: Connection's
 * exact Fetch registry keys routes by `new URL(request.url).pathname`, so a
 * `/media/<id>` route can never match — the handler would be dead code and every
 * `<img src>` would 404. One pathname with `?id=` keeps the route exact while
 * still addressing any number of artifacts.
 */
export const MEDIA_PATH = `/api/${ENDPOINT}/media`

/** Build the media URL for one generation id. */
export function mediaPathFor(id: string): string {
  return `${MEDIA_PATH}?id=${encodeURIComponent(id)}`
}

/**
 * Extract the generation id from a media request, or undefined when malformed.
 *
 * Accepts the full URL or a bare search string; the store re-validates the id
 * shape, so this only has to reject an absent or empty value.
 */
export function mediaIdFrom(url: string): string | undefined {
  let search: string
  try {
    search = url.includes('?') ? new URL(url, 'http://localhost').search : url
  } catch {
    return undefined
  }
  const id = new URLSearchParams(search).get('id')
  return id === null || id === '' ? undefined : id
}

/** Every request the dashboard can send to the Host. */
export type StudioRequest =
  | { readonly action: 'state'; readonly probeModels?: boolean }
  | {
      /**
       * Start a generation in the BACKGROUND and answer immediately.
       *
       * The panel never awaits a generation: a video render takes minutes and the
       * user is expected to look elsewhere. The outcome is read back through
       * `state`, which is also what makes a job survive the panel unmounting.
       */
      readonly action: 'start'
      readonly request: GenerationRequest
      /** Id of the failed record being retried, when this starts a retry. */
      readonly retryOf?: string
    }
  | {
      readonly action: 'retry'
      readonly id: string
      /**
       * Keep retrying a retryable failure until the Host's attempt budget runs out.
       *
       * The free video queue is full for minutes at a time, so a single retry
       * usually lands in the same full queue. Opting in moves the wait loop onto
       * the Host, where it survives the panel being closed.
       */
      readonly retryAll?: boolean
    }
  | { readonly action: 'cancel'; readonly id: string }
  | { readonly action: 'optimize'; readonly prompt: string; readonly kind: MediaKind }
  | { readonly action: 'delete'; readonly id: string }
  /**
   * Delete several records at once (the gallery's multi-select mode).
   *
   * One call instead of N keeps the index write single: a bulk delete that
   * failed halfway would leave the gallery showing a state the user never
   * confirmed. Unknown ids are ignored, so a stale selection is harmless.
   */
  | { readonly action: 'deleteMany'; readonly ids: readonly string[] }
  | { readonly action: 'clear' }
  /** Read the configurable catalog (used by the Settings section). */
  | { readonly action: 'models' }
  /**
   * Persist a user catalog into this profile's DSH settings.
   *
   * `null` resets to the shipped catalog (the config's empty sentinel). The Host
   * validates the list against the Config schema, writes it through the DSH
   * settings service, and answers with the resulting live catalog.
   */
  | { readonly action: 'saveModels'; readonly models: readonly ModelConfig[] | null }
  /** Read every configured provider plus driver metadata, key state and defaults. */
  | { readonly action: 'providers' }
  /**
   * Replace the whole provider list (the Settings page saves one draft batch).
   *
   * `defaultImageModel` / `defaultVideoModel` are qualified model keys; an empty
   * string clears the explicit default. They are omitted when the caller did not
   * edit them.
   */
  | {
      readonly action: 'saveProviders'
      readonly providers: readonly ProviderConfig[]
      readonly defaultImageModel?: string
      readonly defaultVideoModel?: string
    }
  /** Write or clear one provider secret; `null` clears it. */
  | {
      readonly action: 'setProviderKey'
      readonly id: string
      readonly role: 'apiKey' | 'secretKey'
      readonly value: string | null
    }
  /** Validate one provider locally, and optionally against the live endpoint. */
  | { readonly action: 'testProvider'; readonly id: string; readonly live?: boolean }

/** The Host's answer to one request. */
export interface StudioResult {
  readonly state: StudioState
  /** The generation just produced, when the request created one. */
  readonly created?: Generation
  /** The rewritten prompt, when the request was a prompt optimization. */
  readonly prompt?: string
  /** The live catalog, when the request read or wrote it. */
  readonly models?: ModelsConfig
  /** Provider configuration, when the request read or wrote it. */
  readonly providers?: ProvidersConfig
  /** One provider connection test result. */
  readonly test?: ProviderTestResult
}

// ════════════════════════════════════════════════════════════════════════════
// Providers: multiple image/video suppliers behind one studio
// ════════════════════════════════════════════════════════════════════════════

/** Upper bounds that keep a hand-edited Settings file from exploding the UI. */
export const MAX_PROVIDERS = 12
export const MAX_MODELS_PER_PROVIDER = 30
export const MAX_TOTAL_MODELS = 120

/** The implicit provider that the legacy single-vendor configuration maps to. */
export const DEFAULT_PROVIDER_ID = 'agnes'

/** Provider id shape: lowercase, digits and inner hyphens. */
export const PROVIDER_ID_PATTERN = /^[a-z][a-z0-9-]{1,31}$/

/** Method used to authenticate against a provider endpoint. */
export type ProviderAuthKind = 'auto' | 'bearer' | 'header' | 'query' | 'jwt-hmac' | 'none'

/** Every auth kind a provider may select; `auto` means "the driver decides". */
export const PROVIDER_AUTH_KINDS: readonly ProviderAuthKind[] = ['auto', 'bearer', 'header', 'query', 'jwt-hmac', 'none']

/** Whether a wire value is a supported auth kind. */
export function isProviderAuthKind(value: unknown): value is ProviderAuthKind {
  return typeof value === 'string' && (PROVIDER_AUTH_KINDS as readonly string[]).includes(value)
}

/**
 * One model as the user configures it under a provider.
 *
 * Same capability fields as the legacy {@link ModelConfig}, plus `extra`: a JSON
 * object text of request fields merged by the driver AFTER its own mapping (for
 * `quality`, `watermark`, `negative_prompt`, `fps`, …). Empty text means none.
 */
export interface ProviderModelConfig {
  readonly id: string
  readonly kind: MediaKind
  readonly label: string
  readonly note: string
  readonly sizes: readonly string[]
  readonly ratios: readonly string[]
  readonly modes: readonly string[]
  readonly seconds: readonly number[]
  readonly maxImages: number
  readonly supportsVideoReference: boolean
  readonly supportsAudioReference: boolean
  /** JSON object text of extra request fields; empty means none. */
  readonly extra: string
}

/**
 * One configured provider, exactly as stored in DSH settings.
 *
 * Secrets never appear here: `apiKeyEnv`/`secretKeyEnv` are credential REFERENCE
 * names resolved through the DSH credentials service (which also falls back to
 * the process environment). Empty reference names are derived from `id`.
 */
export interface ProviderConfig {
  readonly id: string
  readonly label: string
  /** Driver id: `agnes`, `ark`, `dashscope`, `openai`, `kling`, … */
  readonly driver: string
  /** Endpoint override; empty means the driver's default. */
  readonly baseUrl: string
  readonly enabled: boolean
  /** Credential reference for the primary secret. */
  readonly apiKeyEnv: string
  /** Credential reference for the second secret (JWT signers only). */
  readonly secretKeyEnv: string
  readonly authType: ProviderAuthKind
  readonly headerName: string
  readonly headerPrefix: string
  readonly queryParam: string
  /** Allow http:// and private-network base URLs (local inference servers). */
  readonly allowPrivate: boolean
  /** JSON object text of static non-secret headers. */
  readonly headers: string
  /** JSON object text of driver-specific parameters. */
  readonly params: string
  /** Per-provider operation timeout; 0 means the driver default. */
  readonly timeoutMs: number
  readonly models: readonly ProviderModelConfig[]
}

/** One credential reference's state, never its value. */
export interface ProviderKeyStatus {
  readonly configured: boolean
  readonly source?: string
  readonly writable: boolean
  readonly masked?: string
}

/** Key state for every secret role a driver needs. */
export interface ProviderKeyStatuses {
  readonly apiKey: ProviderKeyStatus
  readonly secretKey?: ProviderKeyStatus
}

/** The auth capabilities a driver advertises to the Settings page. */
export interface DriverAuthInfo {
  readonly defaultKind: ProviderAuthKind
  readonly supported: readonly ProviderAuthKind[]
  readonly defaultHeader?: string
  readonly defaultQueryParam?: string
  readonly secretRoles: readonly ('apiKey' | 'secretKey')[]
}

/** One driver as the Settings page and the agent tools see it. */
export interface DriverInfo {
  readonly id: string
  readonly label: string
  readonly kinds: readonly MediaKind[]
  readonly defaultBaseUrl: string
  readonly defaultTimeoutMs: number
  readonly auth: DriverAuthInfo
  /** Prefilled models for the add-provider wizard. */
  readonly defaultModels: readonly ProviderModelConfig[]
}

/** A provider as the studio page's lightweight summary needs it (no key state). */
export interface ProviderSummary {
  readonly id: string
  readonly label: string
  readonly driver: string
  readonly enabled: boolean
  readonly modelCount: number
}

/** One provider as the Settings page reads it: config, live models, key state. */
export interface ProviderView {
  readonly config: ProviderConfig
  /** Normalized models with `providerId`/`key` filled in. */
  readonly models: readonly ModelSpec[]
  readonly keys: ProviderKeyStatuses
  /** Result of the last explicit connection test in this process, when any. */
  readonly status?: {
    readonly ok: boolean
    readonly checkedAt: string
    readonly message: string
  }
}

/** The whole provider configuration, as the Settings page and tools read it. */
export interface ProvidersConfig {
  readonly providers: readonly ProviderView[]
  /** Qualified model keys; empty string means "first enabled model of the kind". */
  readonly defaults: { readonly image: string; readonly video: string }
  /** Built-in driver catalog, for the add-provider wizard and agent tools. */
  readonly drivers: readonly DriverInfo[]
  /** The provider synthesized from the legacy fields, when no providers are set. */
  readonly builtinProvider?: ProviderConfig
  /** Whether a user list is active rather than the synthesized built-in one. */
  readonly custom: boolean
  readonly writable: boolean
  readonly writeError?: string
}

/** One check in a provider test result. */
export interface ProviderTestCheck {
  readonly name: string
  readonly ok: boolean
  readonly detail?: string
}

/** The result of validating (and optionally probing) one provider. */
export interface ProviderTestResult {
  readonly ok: boolean
  readonly checks: readonly ProviderTestCheck[]
}

/** A provider entry with no user overrides, ready for the add-provider wizard. */
export function emptyProviderConfig(driver: DriverInfo, id = ''): ProviderConfig {
  return {
    id,
    label: '',
    driver: driver.id,
    baseUrl: '',
    enabled: true,
    apiKeyEnv: '',
    secretKeyEnv: '',
    authType: 'auto',
    headerName: 'Authorization',
    headerPrefix: '',
    queryParam: 'key',
    allowPrivate: false,
    headers: '',
    params: '',
    timeoutMs: 0,
    models: driver.defaultModels.map((model) => ({ ...model })),
  }
}

/** The qualified key the dashboard and the tools use for one model. */
export function modelKey(providerId: string, modelId: string): string {
  return `${providerId}/${modelId}`
}

/**
 * Split a qualified model key.
 *
 * Only the FIRST slash separates the provider: upstream model ids legitimately
 * contain slashes (`Qwen/Qwen-Image`), and a provider id never does.
 */
export function splitModelKey(key: string): { provider: string; model: string } | undefined {
  const slash = key.indexOf('/')
  if (slash <= 0 || slash === key.length - 1) return undefined
  const provider = key.slice(0, slash)
  const model = key.slice(slash + 1)
  if (provider === '' || model === '') return undefined
  return { provider, model }
}

/** Parse a JSON object text field into a plain record, or report why not. */
export function parseJsonObject(text: string): { value?: Record<string, unknown>; error?: string } {
  const trimmed = text.trim()
  if (trimmed === '') return {}
  let parsed: unknown
  try {
    parsed = JSON.parse(trimmed)
  } catch {
    return { error: '不是合法的 JSON。' }
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return { error: '必须是一个 JSON 对象。' }
  return { value: parsed as Record<string, unknown> }
}

/** Parse a model entry's `extra` JSON text without throwing. */
function parseExtra(value: unknown): Readonly<Record<string, unknown>> | undefined {
  if (value === null || value === undefined) return undefined
  if (typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>
  if (typeof value !== 'string' || value.trim() === '') return undefined
  try {
    const parsed: unknown = JSON.parse(value)
    if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Record<string, unknown>
  } catch {
    return undefined
  }
  return undefined
}

/** Fill one entry's capability defaults for its kind. */
function normalizeKindFields(
  entry: Partial<ProviderModelConfig> | Partial<ModelConfig>,
  kind: MediaKind,
): Pick<ModelSpec, 'sizes' | 'ratios' | 'modes' | 'seconds' | 'maxImages' | 'supportsVideoReference' | 'supportsAudioReference'> {
  const defaults = capabilityDefaults(kind)
  const sizes = uniqueStrings(entry.sizes)
  const ratios = uniqueStrings(entry.ratios)
  const modes = kind === 'video' ? uniqueStrings(entry.modes) : []
  const seconds = kind === 'video' ? uniqueSeconds(entry.seconds) : []
  const maxImages =
    typeof entry.maxImages === 'number' && Number.isFinite(entry.maxImages)
      ? Math.min(MAX_MODEL_IMAGES, Math.max(0, Math.floor(entry.maxImages)))
      : defaults.maxImages
  return {
    sizes: sizes.length > 0 ? sizes : defaults.sizes,
    ratios: ratios.length > 0 ? ratios : defaults.ratios,
    modes: kind === 'video' ? (modes.length > 0 ? modes : defaults.modes) : [],
    seconds: kind === 'video' ? (seconds.length > 0 ? seconds : defaults.seconds) : [],
    maxImages,
    supportsVideoReference: kind === 'video' ? (entry.supportsVideoReference ?? defaults.supportsVideoReference) : false,
    supportsAudioReference: kind === 'video' ? (entry.supportsAudioReference ?? defaults.supportsAudioReference) : false,
  }
}

/**
 * Normalize one provider-scoped model entry.
 *
 * Never throws and never falls back to the shipped catalog: a provider with no
 * usable models simply contributes none, and the caller decides whether to use
 * the driver's defaults instead.
 */
export function normalizeProviderModelEntry(
  entry: Partial<ProviderModelConfig> | null | undefined,
  provider: { readonly id: string; readonly label?: string },
): ModelSpec | undefined {
  if (entry === null || typeof entry !== 'object') return undefined
  const id = typeof entry.id === 'string' ? entry.id.trim() : ''
  const kind = entry.kind === 'video' ? 'video' : entry.kind === 'image' ? 'image' : undefined
  if (id === '' || kind === undefined) return undefined
  const label = typeof entry.label === 'string' && entry.label.trim() !== '' ? entry.label.trim() : id
  const note = typeof entry.note === 'string' ? entry.note.trim() : ''
  const extra = parseExtra(entry.extra)
  return {
    id,
    kind,
    providerId: provider.id,
    ...(provider.label === undefined || provider.label === '' ? {} : { providerLabel: provider.label }),
    key: modelKey(provider.id, id),
    label,
    note,
    ...normalizeKindFields(entry, kind),
    ...(extra === undefined ? {} : { extra }),
  }
}

/**
 * Normalize the model list of one provider.
 *
 * Falls back to the driver's `defaultModels` only when the user configured none:
 * an explicitly emptied list must not silently resurrect defaults the user just
 * deleted — except during the initial `emptyProviderConfig` wizard, where the
 * defaults are written into the config itself.
 */
export function normalizeProviderModels(
  entries: readonly (Partial<ProviderModelConfig> | Partial<ModelConfig>)[] | undefined,
  provider: { readonly id: string; readonly label?: string },
  fallback: readonly (Partial<ProviderModelConfig> | Partial<ModelConfig>)[] | undefined = undefined,
): ModelSpec[] {
  // Dedupe by kind + id, not id alone: Kling (and a few other vendors) reuse one
  // upstream model name for both an image and a video endpoint, and dropping the
  // video entry would silently remove half the provider's capability.
  const seen = new Set<string>()
  const models: ModelSpec[] = []
  const take = (list: readonly (Partial<ProviderModelConfig> | Partial<ModelConfig>)[] | undefined): void => {
    if (!Array.isArray(list)) return
    for (const entry of list) {
      const model = normalizeProviderModelEntry(entry as Partial<ProviderModelConfig>, provider)
      if (model === undefined) continue
      const identity = `${model.kind}:${model.id}`
      if (seen.has(identity)) continue
      seen.add(identity)
      models.push(model)
      if (models.length >= MAX_MODELS_PER_PROVIDER) return
    }
  }
  take(entries)
  if (models.length === 0) take(fallback)
  // A qualified key must be unique: when one upstream id is used by several
  // kinds, append `#<kind>` so tool enums and picker values stay unambiguous.
  const counts = new Map<string, number>()
  for (const model of models) counts.set(model.id, (counts.get(model.id) ?? 0) + 1)
  return models.map((model) =>
    (counts.get(model.id) ?? 0) > 1 ? { ...model, key: `${provider.id}/${model.id}#${model.kind}` } : model,
  )
}

/**
 * Parse one qualified model reference.
 *
 * `provider/model` normally, or `provider/model#kind` when the vendor reuses one
 * model name across capabilities.
 */
export function parseModelRef(reference: string): { provider: string; model: string; kind?: MediaKind } | undefined {
  const split = splitModelKey(reference)
  if (split === undefined) return undefined
  const hash = split.model.lastIndexOf('#')
  if (hash <= 0) return { provider: split.provider, model: split.model }
  const kind = split.model.slice(hash + 1)
  if (kind !== 'image' && kind !== 'video') return { provider: split.provider, model: split.model }
  return { provider: split.provider, model: split.model.slice(0, hash), kind }
}

/**
 * Resolve the effective default model keys for both capabilities.
 *
 * An explicit key wins only while it still names an enabled provider's model of
 * the right kind; otherwise the first enabled model of that kind. This is what
 * makes deleting a provider (or disabling it) self-heal the default instead of
 * leaving a dangling key in the picker.
 */
export function deriveDefaults(
  models: readonly ModelSpec[],
  providers: readonly { readonly id: string; readonly enabled: boolean }[],
  preferred: { readonly image: string; readonly video: string },
): { image: string; video: string } {
  const enabled = new Set(providers.filter((provider) => provider.enabled).map((provider) => provider.id))
  const pick = (kind: MediaKind, key: string): string => {
    if (key !== '') {
      const split = splitModelKey(key)
      if (split !== undefined && enabled.has(split.provider)) {
        const hit = models.find((model) => model.key === key && model.kind === kind)
        if (hit?.key !== undefined) return hit.key
      }
    }
    const first = models.find(
      (model) => model.kind === kind && model.key !== undefined && (model.providerId === undefined || enabled.has(model.providerId)),
    )
    return first?.key ?? ''
  }
  return { image: pick('image', preferred.image), video: pick('video', preferred.video) }
}
