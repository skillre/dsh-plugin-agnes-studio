/**
 * The generation runtime: the one place a request becomes a stored artifact.
 *
 * Both entry points — the dashboard route and the model tools — call the same
 * `generate` so a picture produced from the panel and one produced by a tool are
 * identical: same provider routing, same validation, same stored record.
 *
 * Provider routing happens ONCE per attempt: the request (or the default model)
 * resolves to `{provider, model}`, the provider's secrets are re-resolved for
 * every attempt (so a rotated key reaches the next request without a restart),
 * and the driver owns everything protocol-specific from there.
 */

import { asStudioError, keyMissing, providerDisabled, providerGone, StudioError } from './errors.js'
import { dataUriFor, defaultSleep } from './agnes.js'
import { newGenerationId, type StudioStore } from './store.js'
import { downloadArtifact } from './providers/http.js'
import { driverInfos, resolveCatalog } from './providers/catalog.js'
import type { Catalog } from './providers/catalog.js'
import type { DriverEnv, DriverRegistry, DriverSecrets } from './providers/types.js'
import { validateRequestForModel } from './providers/validate.js'
import type { ProviderSettingsPort } from './providerSettings.js'
import {
  BUILTIN_MODELS,
  defaultModelFor,
  isStoredReference,
  preferredOption,
  preferredSeconds,
  parseModelRef,
  splitModelKey,
  type Generation,
  type GenerationRequest,
  type KeySource,
  type MediaKind,
  type MediaReference,
  type ModelConfig,
  type ModelSpec,
  type ModelsConfig,
  type ProvidersConfig,
  type ProviderTestResult,
  type RunningJob,
  type StudioState,
} from './types.js'

/** Resolve one provider's secrets plus where they came from. */
export interface SecretResolution {
  readonly secrets: DriverSecrets
  readonly source: KeySource
}

/** The secret resolver the runtime depends on. */
export type ProviderSecretResolver = (provider: {
  readonly id: string
  readonly label: string
  readonly driver: string
  readonly apiKeyEnv: string
  readonly secretKeyEnv: string
}) => Promise<SecretResolution>

/**
 * The settings-service port behind the legacy model catalog.
 *
 * Kept as an interface so this module stays free of DSH-service details and unit
 * tests can supply a plain in-memory implementation.
 */
export interface ModelSettingsPort {
  read(): Promise<ModelsConfig>
  save(models: readonly ModelConfig[] | null): Promise<ModelsConfig>
}

/** Dependencies the runtime needs. */
export interface RuntimeDeps {
  readonly store: StudioStore
  /** The live provider/model catalog, read per operation. */
  readonly catalog: () => Catalog
  /** The built-in driver registry. */
  readonly registry: DriverRegistry
  /** Resolve provider secrets per operation (never cached). */
  readonly resolveSecrets: ProviderSecretResolver
  readonly imageTimeoutMs: number
  readonly videoTimeoutMs: number
  readonly pollIntervalMs: number
  readonly maxMediaBytes: number
  readonly retryAttempts?: number
  readonly retryBaseDelayMs?: number
  readonly retryMaxDelayMs?: number
  /** Settings persistence for the provider list; absent in a headless runtime. */
  readonly providerSettings?: ProviderSettingsPort
  /** Settings persistence for the LEGACY model catalog; kept for compatibility. */
  readonly modelSettings?: ModelSettingsPort
  readonly fetchImpl?: (input: string, init?: RequestInit) => Promise<Response>
  readonly sleep?: (ms: number, signal?: AbortSignal) => Promise<void>
  readonly now?: () => Date
  readonly log?: (event: string, fields?: Record<string, unknown>) => void
}

/** The runtime surface the route and the tools share. */
export interface StudioRuntime {
  state(options?: { probeModels?: boolean; signal?: AbortSignal }): Promise<StudioState>
  generate(request: GenerationRequest, options?: GenerateOptions): Promise<Generation>
  start(request: GenerationRequest, options?: GenerateOptions): Promise<RunningJob>
  cancel(id: string): boolean
  optimize(request: OptimizeRequest, options?: { signal?: AbortSignal }): Promise<string>
  remove(id: string): Promise<boolean>
  /** Remove several records at once; returns how many existed. */
  removeMany(ids: readonly string[]): Promise<number>
  clear(): Promise<number>
  readMedia(id: string): Promise<{ bytes: Uint8Array; mediaType: string } | undefined>
  mediaPath(id: string): Promise<string | undefined>
  isConfigured(): Promise<boolean>
  /** The ACTIVE model catalog, read at call time. */
  models(): readonly ModelSpec[]
  /** The effective default model keys. */
  defaults(): { readonly image: string; readonly video: string }
  /** Read the configurable catalog and this profile's write capability (legacy). */
  modelsConfig(): Promise<ModelsConfig>
  /** Persist a user catalog; null resets to the shipped default (legacy). */
  saveModels(models: readonly ModelConfig[] | null): Promise<ModelsConfig>
  /** Read the provider configuration (Settings page / agent tools). */
  providersConfig(): Promise<ProvidersConfig>
  /** Replace the provider list plus defaults. */
  saveProviders(providers: readonly import('./types.js').ProviderConfig[], defaults?: { image?: string; video?: string }): Promise<ProvidersConfig>
  /** Delete one provider. */
  removeProvider(id: string): Promise<ProvidersConfig>
  /** Write or clear one provider secret. */
  setProviderKey(id: string, role: 'apiKey' | 'secretKey', value: string | null): Promise<ProvidersConfig>
  /** Validate one provider locally, optionally against the live endpoint. */
  testProvider(id: string, options?: { live?: boolean; signal?: AbortSignal }): Promise<ProviderTestResult>
  /** Abort every running job; called from the plugin Fiber's teardown. */
  dispose(): void
}

/** One prompt-optimization request. */
export interface OptimizeRequest {
  readonly prompt: string
  readonly kind: MediaKind
}

/** One generate call's options. */
export interface GenerateOptions {
  readonly signal?: AbortSignal
  readonly retryOf?: string
  readonly retryAll?: boolean
}

/** Normalize the parameters actually sent, for the record's detail view. */
function paramsOf(request: GenerationRequest): Record<string, string | number | boolean | null> {
  const base: Record<string, string | number | boolean | null> = {
    model: request.model,
    size: request.size,
    ratio: request.ratio,
  }
  if (request.provider !== undefined) base['provider'] = request.provider
  if (request.kind === 'video') {
    base['mode'] = request.mode
    base['seconds'] = request.seconds
    if (request.seed !== undefined) base['seed'] = request.seed
  }
  base['references'] = request.references.length
  for (const kind of ['image', 'video', 'audio'] as const) {
    const count = request.references.filter((reference) => reference.kind === kind).length
    if (count > 0) base[`${kind}References`] = count
  }
  return base
}

/** The default request for a capability, used when a tool omits parameters. */
export function defaultRequest(kind: MediaKind, prompt: string, models: readonly ModelSpec[]): GenerationRequest {
  const model = defaultModelFor(models, kind)
  if (model === undefined) {
    throw new StudioError('invalid-model', `没有可用的${kind === 'image' ? '图片' : '视频'}模型，请先在设置中配置。`)
  }
  const provider = model.providerId
  if (kind === 'image') {
    return {
      kind: 'image',
      prompt,
      model: model.id,
      ...(provider === undefined ? {} : { provider }),
      size: preferredOption(model.sizes, ['1K', '1024x1024']),
      ratio: preferredOption(model.ratios, ['1:1']),
      references: [],
    }
  }
  return {
    kind: 'video',
    prompt,
    model: model.id,
    ...(provider === undefined ? {} : { provider }),
    mode: preferredOption(model.modes, ['text']),
    size: preferredOption(model.sizes, ['720P', '1280x720']),
    ratio: preferredOption(model.ratios, ['16:9']),
    seconds: preferredSeconds(model.seconds, [5]),
    references: [],
  }
}

/** Resolve the provider + model one request targets, or throw a precise refusal. */
export function resolveTarget(catalog: Catalog, request: GenerationRequest): { provider: import('./providers/types.js').ResolvedProvider; model: ModelSpec } {
  const explicitProvider = request.provider
  let providerId = explicitProvider
  let modelId = request.model
  let explicitKind: MediaKind | undefined
  if (providerId === undefined) {
    const ref = parseModelRef(request.model)
    if (ref !== undefined && catalog.providers.some((provider) => provider.id === ref.provider)) {
      providerId = ref.provider
      modelId = ref.model
      explicitKind = ref.kind
    }
  } else {
    const ref = parseModelRef(`${providerId}/${request.model}`)
    if (ref !== undefined) {
      modelId = ref.model
      explicitKind = ref.kind
    }
  }
  if (providerId !== undefined) {
    const provider = catalog.providers.find((entry) => entry.id === providerId)
    if (provider === undefined) throw providerGone(providerId)
    if (!provider.enabled) throw providerDisabled(provider.label)
    const model = provider.models.find((entry) => entry.id === modelId)
    if (model === undefined) {
      throw new StudioError('model-not-found', `供应商「${provider.label}」里没有模型 ${modelId}；请到设置里添加。`)
    }
    if (model.kind !== request.kind || (explicitKind !== undefined && explicitKind !== model.kind)) {
      throw new StudioError('invalid-model', `${provider.label} / ${modelId} 不是${request.kind === 'image' ? '图片' : '视频'}模型。`)
    }
    return { provider, model }
  }
  // No provider named: accept an unambiguous raw model id.
  const matches = catalog.models.filter((model) => model.id === request.model && model.kind === request.kind)
  if (matches.length === 0) {
    const wrongKind = catalog.models.find((model) => model.id === request.model)
    if (wrongKind !== undefined) {
      throw new StudioError('invalid-model', `${request.model} 是${wrongKind.kind === 'image' ? '图片' : '视频'}模型，不能用于${request.kind === 'image' ? '生图' : '生视频'}。`)
    }
    const available = [...new Set(catalog.models.map((model) => model.key ?? model.id))].slice(0, 8)
    throw new StudioError('model-not-found', `未知模型 ${request.model}。可用：${available.join(' / ') || '（没有配置任何模型）'}`)
  }
  const preferred = catalog.defaults[request.kind]
  const chosen = matches.find((model) => model.key === preferred) ?? matches[0]
  if (chosen === undefined || chosen.providerId === undefined) throw new StudioError('model-not-found', `无法确定 ${request.model} 属于哪个供应商。`)
  const provider = catalog.providers.find((entry) => entry.id === chosen.providerId)
  if (provider === undefined) throw providerGone(chosen.providerId)
  return { provider, model: chosen }
}

/** Create the runtime over one store and configuration. */
export function createRuntime(deps: RuntimeDeps): StudioRuntime {
  const now = deps.now ?? (() => new Date())
  const sleep = deps.sleep ?? defaultSleep
  const fetchImpl = deps.fetchImpl ?? ((input: string, init?: RequestInit) => fetch(input, init))

  interface JobEntry {
    job: RunningJob
    readonly controller: AbortController
  }
  const jobs = new Map<string, JobEntry>()

  /** The enabled provider that owns a default key, else the first enabled one. */
  const defaultProvider = (catalog: Catalog, kind: MediaKind): import('./providers/types.js').ResolvedProvider | undefined => {
    const key = catalog.defaults[kind]
    const split = key === '' ? undefined : splitModelKey(key)
    const byDefault = split === undefined ? undefined : catalog.providers.find((provider) => provider.id === split.provider && provider.enabled)
    if (byDefault !== undefined) return byDefault
    return catalog.providers.find((provider) => provider.enabled && provider.models.some((model) => model.kind === kind))
  }

  /** Build the driver environment for one operation. */
  const makeEnv = (
    provider: import('./providers/types.js').ResolvedProvider,
    secrets: DriverSecrets,
    options: { signal?: AbortSignal | undefined; extra?: Readonly<Record<string, unknown>> },
  ): DriverEnv => {
    const env: DriverEnv = {
      provider,
      secrets,
      fetchImpl,
      sleep,
      imageTimeoutMs: deps.imageTimeoutMs,
      videoTimeoutMs: provider.timeoutMs > 0 ? provider.timeoutMs : deps.videoTimeoutMs,
      pollIntervalMs: deps.pollIntervalMs,
      maxMediaBytes: deps.maxMediaBytes,
      ...(options.signal === undefined ? {} : { signal: options.signal }),
      log: (event: string, fields?: Record<string, unknown>) => deps.log?.(event, fields),
      extra: options.extra ?? {},
      download: (url: string, downloadOptions?: { timeoutMs?: number; signal?: AbortSignal; headers?: Readonly<Record<string, string>> }) =>
        downloadArtifact(env, url, downloadOptions ?? {}),
    }
    return env
  }

  /** Build the state document the dashboard renders. */
  const buildState = async (generations: readonly Generation[], extra: Partial<StudioState> = {}): Promise<StudioState> => {
    const catalog = deps.catalog()
    const provider = defaultProvider(catalog, 'image') ?? defaultProvider(catalog, 'video')
    let configured = false
    let keySource: KeySource = 'none'
    if (provider !== undefined) {
      try {
        const resolution = await deps.resolveSecrets(provider)
        configured = resolution.secrets.apiKey.trim() !== ''
        keySource = configured ? resolution.source : 'none'
      } catch {
        configured = false
      }
    }
    return {
      configured,
      keySource,
      baseUrl: provider?.baseUrl ?? '',
      models: catalog.models,
      modelsCustom: catalog.custom,
      providers: catalog.providers.map((entry) => ({
        id: entry.id,
        label: entry.label,
        driver: entry.driver,
        enabled: entry.enabled,
        modelCount: entry.models.length,
      })),
      upstreamModels: [],
      generations,
      running: [...jobs.values()].map((entry) => entry.job),
      ...extra,
    }
  }

  const registerJob = (job: RunningJob, external?: AbortSignal): AbortController => {
    const controller = new AbortController()
    const onExternalAbort = (): void => controller.abort(external?.reason)
    if (external !== undefined) {
      if (external.aborted) controller.abort(external.reason)
      else external.addEventListener('abort', onExternalAbort, { once: true })
    }
    jobs.set(job.id, { job, controller })
    return controller
  }

  interface RetryProgress {
    readonly attempt?: number
    readonly maxAttempts?: number
    readonly nextAttemptAt?: string | undefined
  }

  const updateJob = (id: string, patch: RetryProgress): void => {
    const entry = jobs.get(id)
    if (entry === undefined) return
    const next: { -readonly [K in keyof RunningJob]: RunningJob[K] } = { ...entry.job }
    if (patch.attempt !== undefined) next.attempt = patch.attempt
    if (patch.maxAttempts !== undefined) next.maxAttempts = patch.maxAttempts
    if (patch.nextAttemptAt === undefined) delete next.nextAttemptAt
    else next.nextAttemptAt = patch.nextAttemptAt
    entry.job = next
  }

  const unregisterJob = (id: string): void => {
    jobs.delete(id)
  }

  /** Resolve everything a generation needs before any network call. */
  const begin = async (
    request: GenerationRequest,
    options: GenerateOptions,
  ): Promise<{
    job: RunningJob
    controller: AbortController
    id: string
    createdAt: string
    attemptStartedAt: number
    resolved: GenerationRequest
    provider: import('./providers/types.js').ResolvedProvider
    model: ModelSpec
    secrets: DriverSecrets
    maxAttempts: number
  }> => {
    const target = resolveTarget(deps.catalog(), request)
    let resolution: SecretResolution
    try {
      resolution = await deps.resolveSecrets(target.provider)
    } catch (error) {
      if (error instanceof StudioError && error.code === 'key-missing') throw error
      throw keyMissing(target.provider.label, target.provider.apiKeyEnv)
    }
    if (resolution.secrets.apiKey.trim() === '') throw keyMissing(target.provider.label, target.provider.apiKeyEnv)
    validateRequestForModel(request, target.model, {
      allowPrivate: target.provider.allowPrivate,
      providerLabel: target.provider.label,
    })
    const resolved = await resolveReferences(request)
    const id = options.retryOf ?? newGenerationId()
    const createdAt =
      options.retryOf === undefined
        ? now().toISOString()
        : ((await deps.store.list()).find((entry) => entry.id === options.retryOf)?.createdAt ?? now().toISOString())
    const maxAttempts = retryBudget(options)
    const derivedFrom = derivedFromOf(request)
    const job: RunningJob = {
      id,
      kind: request.kind,
      prompt: request.prompt,
      model: request.model,
      provider: target.provider.id,
      providerLabel: target.provider.label,
      startedAt: now().toISOString(),
      ...(options.retryOf === undefined ? {} : { retryOf: options.retryOf }),
      ...(derivedFrom === undefined ? {} : { derivedFrom }),
      ...(maxAttempts > 1 ? { attempt: 1, maxAttempts } : {}),
    }
    const controller = registerJob(job, options.signal)
    return {
      job,
      controller,
      id,
      createdAt,
      attemptStartedAt: Date.now(),
      resolved,
      provider: target.provider,
      model: target.model,
      secrets: resolution.secrets,
      maxAttempts,
    }
  }

  function retryBudget(options: GenerateOptions): number {
    if (options.retryAll !== true) return 1
    const configured = Math.floor(deps.retryAttempts ?? 1)
    return Number.isFinite(configured) && configured > 1 ? configured : 1
  }

  function retryDelayMs(attempt: number): number {
    const base = Math.max(1, Math.floor(deps.retryBaseDelayMs ?? 1_000))
    const ceiling = Math.max(base, Math.floor(deps.retryMaxDelayMs ?? base))
    const grown = base * 2 ** Math.max(0, attempt - 1)
    return Math.min(ceiling, grown)
  }

  /** Inline every stored-generation reference as a `data:` URI. */
  const resolveReferences = async (request: GenerationRequest): Promise<GenerationRequest> => {
    if (!request.references.some(isStoredReference)) return request
    const generations = await deps.store.list()
    const resolved: MediaReference[] = []
    for (const reference of request.references) {
      if (!isStoredReference(reference)) {
        resolved.push(reference)
        continue
      }
      const id = reference.generationId ?? ''
      const source = generations.find((entry) => entry.id === id)
      if (source === undefined) throw new StudioError('invalid-reference', '找不到这条生成记录，无法作为参考素材。', { generationId: id })
      if (source.kind !== 'image') throw new StudioError('invalid-reference', '只有图片记录可以作为参考素材。', { generationId: id })
      if (source.asset === undefined) throw new StudioError('invalid-reference', '这条记录没有生成成功的图片，无法作为参考图。', { generationId: id })
      const media = await deps.store.readMedia(id)
      if (media === undefined) throw new StudioError('invalid-reference', '这条记录的图片文件已不存在，无法作为参考图。', { generationId: id })
      resolved.push({ kind: 'image', url: dataUriFor(media.mediaType, media.bytes) })
    }
    return { ...request, references: resolved }
  }

  function derivedFromOf(request: GenerationRequest): string | undefined {
    for (const reference of request.references) {
      if (isStoredReference(reference)) return reference.generationId
    }
    return undefined
  }

  interface Attempt {
    readonly request: GenerationRequest
    readonly resolved: GenerationRequest
    readonly id: string
    readonly createdAt: string
    readonly attemptStartedAt: number
    readonly controller: AbortController
    readonly provider: import('./providers/types.js').ResolvedProvider
    readonly model: ModelSpec
    readonly secrets: DriverSecrets
    readonly maxAttempts: number
    readonly attempt: number
    readonly keepAnyFailure: boolean
  }

  /** One network try through the resolved driver. */
  const attemptOnce = async (attempt: Attempt): Promise<{ bytes: Uint8Array; mediaType: string; upstreamId?: string }> => {
    const driver = deps.registry.get(attempt.provider.driver)
    if (driver === undefined) {
      throw new StudioError('driver-unknown', `供应商「${attempt.provider.label}」的驱动 ${attempt.provider.driver} 不存在；请更新插件或修改供应商配置。`)
    }
    const env = makeEnv(attempt.provider, attempt.secrets, {
      signal: attempt.controller.signal,
      extra: attempt.model.extra ?? {},
    })
    const client = driver.createClient(env)
    return attempt.resolved.kind === 'image'
      ? client.generateImage(attempt.resolved, { signal: attempt.controller.signal })
      : client.generateVideo(attempt.resolved, { signal: attempt.controller.signal })
  }

  /** Run one generation to a settled record and store it. */
  const runGeneration = async (attempt: Attempt): Promise<Generation> => {
    const { request, resolved, id, createdAt, attemptStartedAt: started, controller, keepAnyFailure, provider } = attempt
    const derivedFrom = derivedFromOf(request)
    const base = {
      id,
      kind: request.kind,
      model: request.model,
      provider: provider.id,
      providerLabel: provider.label,
      driver: provider.driver,
      prompt: request.prompt,
      params: paramsOf(request),
      createdAt,
      request,
      ...(derivedFrom === undefined ? {} : { derivedFrom }),
    }

    let attemptNo = attempt.attempt
    let outcome: { bytes: Uint8Array; mediaType: string; upstreamId?: string }
    for (;;) {
      try {
        outcome = await attemptOnce(attempt)
        break
      } catch (error) {
        if (controller.signal.aborted) throw new StudioError('cancelled', '请求已取消。')
        const failure = asStudioError(error)
        const canRetry = failure.retryable === true && attemptNo < attempt.maxAttempts
        if (!canRetry) {
          const settledAt = now()
          const failed: Generation = {
            ...base,
            status: 'failed',
            finishedAt: settledAt.toISOString(),
            durationMs: settledAt.getTime() - started,
            errorCode: failure.code,
            error: failure.message,
            ...(failure.retryable ? { retryable: true } : {}),
            ...(attemptNo > 1 ? { attempts: attemptNo } : {}),
          }
          if (failure.code !== 'cancelled' && (keepAnyFailure || failure.retryable === true || failure.code === 'timeout')) {
            await deps.store.append(failed, new Uint8Array(0), 'application/octet-stream').catch(() => undefined)
            throw new StudioError(failure.code, failure.message, { ...failure.details, recordId: id }, failure.retryable)
          }
          throw failure
        }
        const delay = retryDelayMs(attemptNo)
        updateJob(id, {
          attempt: attemptNo + 1,
          maxAttempts: attempt.maxAttempts,
          nextAttemptAt: new Date(now().getTime() + delay).toISOString(),
        })
        await sleep(delay, controller.signal)
        if (controller.signal.aborted) throw new StudioError('cancelled', '请求已取消。')
        attemptNo += 1
        updateJob(id, { attempt: attemptNo, maxAttempts: attempt.maxAttempts, nextAttemptAt: undefined })
      }
    }

    const settledAt = now()
    const record: Generation = {
      ...base,
      status: 'succeeded',
      finishedAt: settledAt.toISOString(),
      durationMs: settledAt.getTime() - started,
      ...(outcome.upstreamId === undefined ? {} : { upstreamId: outcome.upstreamId }),
      ...(attemptNo > 1 ? { attempts: attemptNo } : {}),
    }
    return deps.store.append(record, outcome.bytes, outcome.mediaType)
  }

  /** Default model keys from the live catalog. */
  const defaults = (): { image: string; video: string } => deps.catalog().defaults

  return {
    async state(options = {}) {
      const generations = await deps.store.list()
      if (options.probeModels !== true) return buildState(generations)
      const catalog = deps.catalog()
      const provider = defaultProvider(catalog, 'image') ?? defaultProvider(catalog, 'video')
      if (provider === undefined) return buildState(generations, { upstreamModels: [] })
      try {
        const resolution = await deps.resolveSecrets(provider)
        const driver = deps.registry.get(provider.driver)
        const client = driver?.createClient(makeEnv(provider, resolution.secrets, { signal: options.signal }))
        if (client?.listModels === undefined) return buildState(generations, { upstreamModels: [] })
        const probe = await client.listModels({ signal: options.signal })
        return buildState(
          generations,
          probe.error === undefined ? { upstreamModels: probe.models } : { upstreamModels: probe.models, upstreamModelsError: probe.error },
        )
      } catch (error) {
        return buildState(generations, { upstreamModels: [], upstreamModelsError: error instanceof Error ? error.message : String(error) })
      }
    },

    async generate(request, options = {}) {
      const begun = await begin(request, options)
      try {
        return await runGeneration({
          request,
          resolved: begun.resolved,
          id: begun.id,
          createdAt: begun.createdAt,
          attemptStartedAt: begun.attemptStartedAt,
          controller: begun.controller,
          provider: begun.provider,
          model: begun.model,
          secrets: begun.secrets,
          maxAttempts: begun.maxAttempts,
          attempt: 1,
          keepAnyFailure: options.retryOf !== undefined,
        })
      } finally {
        unregisterJob(begun.id)
      }
    },

    async start(request, options = {}) {
      const begun = await begin(request, options)
      void runGeneration({
        request,
        resolved: begun.resolved,
        id: begun.id,
        createdAt: begun.createdAt,
        attemptStartedAt: begun.attemptStartedAt,
        controller: begun.controller,
        provider: begun.provider,
        model: begun.model,
        secrets: begun.secrets,
        maxAttempts: begun.maxAttempts,
        attempt: 1,
        keepAnyFailure: true,
      })
        .catch(() => undefined)
        .finally(() => unregisterJob(begun.id))
      return begun.job
    },

    cancel(id) {
      const entry = jobs.get(id)
      if (entry === undefined) return false
      entry.controller.abort()
      return true
    },

    async optimize(request, options = {}) {
      const prompt = request.prompt.trim()
      if (prompt === '') throw new StudioError('bad-request', '请先写一个提示词，再让模型帮忙优化。')
      const catalog = deps.catalog()
      const preferred = defaultProvider(catalog, 'image')
      const ordered = preferred === undefined ? catalog.providers : [preferred, ...catalog.providers.filter((provider) => provider.id !== preferred.id)]
      for (const provider of ordered) {
        if (!provider.enabled) continue
        const driver = deps.registry.get(provider.driver)
        if (driver === undefined) continue
        let secrets: DriverSecrets
        try {
          secrets = (await deps.resolveSecrets(provider)).secrets
        } catch {
          continue
        }
        const client = driver.createClient(makeEnv(provider, secrets, { signal: options.signal }))
        if (typeof client.optimizePrompt !== 'function') continue
        return client.optimizePrompt({ prompt, kind: request.kind }, { signal: options.signal })
      }
      throw new StudioError('invalid-parameter', '当前可用的供应商都不支持提示词优化；请直接填写提示词。')
    },

    dispose() {
      for (const entry of jobs.values()) entry.controller.abort()
      jobs.clear()
    },

    async remove(id) {
      return deps.store.remove(id)
    },

    async removeMany(ids) {
      return deps.store.removeMany(ids)
    },

    async clear() {
      return deps.store.clear()
    },

    async readMedia(id) {
      const media = await deps.store.readMedia(id)
      return media === undefined ? undefined : { bytes: media.bytes, mediaType: media.mediaType }
    },

    async mediaPath(id) {
      return deps.store.mediaPath(id)
    },

    async isConfigured() {
      const catalog = deps.catalog()
      const provider = defaultProvider(catalog, 'image') ?? defaultProvider(catalog, 'video')
      if (provider === undefined) return false
      try {
        const resolution = await deps.resolveSecrets(provider)
        return resolution.secrets.apiKey.trim() !== ''
      } catch {
        return false
      }
    },

    models() {
      return deps.catalog().models
    },

    defaults,

    async modelsConfig() {
      if (deps.modelSettings !== undefined) return deps.modelSettings.read()
      const catalog = deps.catalog()
      return {
        models: catalog.models,
        builtin: BUILTIN_MODELS,
        custom: catalog.custom,
        writable: false,
        writeError: '当前部署没有挂载 DSH 设置服务，模型目录只能通过配置文件修改。',
      }
    },

    async saveModels(models) {
      if (deps.modelSettings === undefined) {
        throw new StudioError('storage-failed', '当前部署没有挂载 DSH 设置服务，无法保存模型目录。')
      }
      return deps.modelSettings.save(models)
    },

    async providersConfig() {
      if (deps.providerSettings !== undefined) return deps.providerSettings.read()
      const catalog = deps.catalog()
      return {
        providers: [],
        defaults: catalog.defaults,
        drivers: driverInfos(deps.registry),
        custom: catalog.custom,
        writable: false,
        writeError: '当前部署没有挂载 DSH 设置服务，供应商配置只能通过配置文件修改。',
      }
    },

    async saveProviders(providers, nextDefaults = {}) {
      if (deps.providerSettings === undefined) throw new StudioError('storage-failed', '当前部署没有挂载 DSH 设置服务，无法保存供应商配置。')
      return deps.providerSettings.save(providers, nextDefaults)
    },

    async removeProvider(id) {
      if (deps.providerSettings === undefined) throw new StudioError('storage-failed', '当前部署没有挂载 DSH 设置服务，无法删除供应商。')
      return deps.providerSettings.remove(id)
    },

    async setProviderKey(id, role, value) {
      if (deps.providerSettings === undefined) throw new StudioError('storage-failed', '当前部署没有挂载 DSH 凭据服务，无法保存密钥。')
      return deps.providerSettings.setKey(id, role, value)
    },

    async testProvider(id, options = {}) {
      if (deps.providerSettings === undefined) throw new StudioError('storage-failed', '当前部署没有挂载 DSH 设置服务，无法测试供应商。')
      return deps.providerSettings.test(id, options)
    },
  }
}

/** The provider catalog builder re-exported for `index.ts`. */
export { resolveCatalog }

/** Re-export for callers that only import this module. */
export type { StudioError }
