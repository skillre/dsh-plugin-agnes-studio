/**
 * Typed Client-side API over the Host's exact Connection routes.
 *
 * The browser RPC caller validates the envelope and the correlation id, so this
 * layer only has to unwrap the endpoint's own result: `ok: true` returns the
 * value, `ok: false` throws an {@link ActionError} carrying the Host's stable
 * code and message. No Host object, function or live Session value crosses this
 * boundary — only lossless JSON.
 */

import type { ClientConnectionLike, RpcResult } from './contracts.js'
import {
  ENDPOINT,
  type GenerationRequest,
  type MediaKind,
  type ModelConfig,
  type ModelsConfig,
  type ProviderConfig,
  type ProviderTestResult,
  type ProvidersConfig,
  type StudioResult,
  type StudioState,
} from '../types.js'

/** Failure raised by the Host; `code` is stable enough to switch on. */
export class ActionError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly details: Record<string, unknown> = {},
  ) {
    super(message)
    this.name = 'ActionError'
  }

  /** Whether the Host marked the identical request as worth retrying. */
  get retryable(): boolean {
    return this.details['retryable'] === true
  }
}

/** The one API face the view uses. */
export interface ClientApi {
  /**
   * Read the full dashboard state (history, configuration and in-flight jobs).
   *
   * `probeModels` is opt-in because it costs an upstream request: the panel polls
   * this while a job runs, and the model catalog does not change per poll.
   */
  state(options?: { signal?: AbortSignal; probeModels?: boolean }): Promise<StudioState>
  /** Start a generation in the background; resolves with the refreshed state. */
  start(request: GenerationRequest, retryOf?: string): Promise<StudioState>
  /**
   * Restart a stored failed record from ITS OWN stored request.
   *
   * `retryAll` asks the Host to keep retrying a retryable failure on its own
   * schedule instead of making the user click again: the free video queue answers
   * "queue full" for minutes, so one manual retry usually lands in the same full
   * queue. The loop runs on the Host, which is why leaving the panel does not
   * stop it.
   */
  retry(id: string, options?: { retryAll?: boolean }): Promise<StudioState>
  /** Cancel one running job. */
  cancel(id: string): Promise<StudioState>
  /** Rewrite a prompt with the text model. */
  optimize(prompt: string, kind: MediaKind): Promise<string>
  /** Delete one generation. */
  remove(id: string, signal?: AbortSignal): Promise<StudioState>
  /**
   * Delete several generations in one Host call.
   *
   * The multi-select gallery needs one index write for the whole selection;
   * looping {@link remove} would also refresh the state once per record.
   */
  removeMany(ids: readonly string[], signal?: AbortSignal): Promise<StudioState>
  /** Delete every generation. */
  clear(signal?: AbortSignal): Promise<StudioState>
  /** Read the configurable model catalog (the Settings page). */
  models(signal?: AbortSignal): Promise<ModelsConfig>
  /** Persist a catalog; `null` resets to the shipped one. */
  saveModels(models: readonly ModelConfig[] | null, signal?: AbortSignal): Promise<ModelsConfig>
  /** Read the provider configuration (Settings page). */
  providers(signal?: AbortSignal): Promise<ProvidersConfig>
  /** Replace the provider list plus default model keys. */
  saveProviders(
    providers: readonly ProviderConfig[],
    defaults?: { image?: string; video?: string },
    signal?: AbortSignal,
  ): Promise<ProvidersConfig>
  /** Write or clear one provider secret (`null` clears). */
  setProviderKey(id: string, role: 'apiKey' | 'secretKey', value: string | null, signal?: AbortSignal): Promise<ProvidersConfig>
  /** Validate one provider locally, optionally live. */
  testProvider(id: string, live?: boolean, signal?: AbortSignal): Promise<ProviderTestResult>
}

/** Unwrap one endpoint result, converting a failure into a thrown error. */
function unwrap<T>(result: RpcResult<T>): T {
  if (result === null || typeof result !== 'object' || !('ok' in result)) {
    throw new ActionError('invalid-response', 'Host 返回了无法识别的 Agnes Studio 响应。')
  }
  if (!result.ok) throw new ActionError(result.error.code, result.error.message, result.error.details)
  return result.value
}

/** Normalize a state payload, so a partial answer cannot crash the view. */
function normalizeState(value: StudioState): StudioState {
  return {
    configured: value?.configured === true,
    keySource: value?.keySource ?? 'none',
    baseUrl: typeof value?.baseUrl === 'string' ? value.baseUrl : '',
    // A Host from an older release may omit the catalog; the page then falls
    // back to its built-in table rather than rendering no model controls.
    models: Array.isArray(value?.models) ? value.models : [],
    modelsCustom: value?.modelsCustom === true,
    providers: Array.isArray(value?.providers) ? value.providers : [],
    upstreamModels: Array.isArray(value?.upstreamModels) ? value.upstreamModels : [],
    ...(typeof value?.upstreamModelsError === 'string' ? { upstreamModelsError: value.upstreamModelsError } : {}),
    generations: Array.isArray(value?.generations) ? value.generations : [],
    running: Array.isArray(value?.running) ? value.running : [],
  }
}

/**
 * Combine the plugin lifetime with one call's signal.
 *
 * `AbortSignal.any` is recent; an older WebView that lacks it would make EVERY
 * call throw and leave the panel permanently on its loading state. The fallback
 * links the two through a plain controller instead.
 */
function combineSignals(lifetime: AbortSignal, signal: AbortSignal): AbortSignal {
  const anyOf = (AbortSignal as unknown as { any?: (signals: AbortSignal[]) => AbortSignal }).any
  if (typeof anyOf === 'function') return anyOf.call(AbortSignal, [lifetime, signal])
  if (lifetime.aborted) return lifetime
  if (signal.aborted) return signal
  const controller = new AbortController()
  const onAbort = (): void => controller.abort()
  lifetime.addEventListener('abort', onAbort, { once: true })
  signal.addEventListener('abort', onAbort, { once: true })
  return controller.signal
}

/** Create the API bound to this plugin's Fiber lifetime. */
export function createApi(connection: ClientConnectionLike, lifetime: AbortSignal): ClientApi {
  const call = async (payload: Record<string, unknown>, signal?: AbortSignal): Promise<StudioResult> => {
    const signalToUse = signal === undefined ? lifetime : combineSignals(lifetime, signal)
    return unwrap(await connection.rpc.call<StudioResult>('/api', ENDPOINT, payload, signalToUse))
  }
  return {
    async state(options = {}) {
      const payload = options.probeModels === true ? { action: 'state', probeModels: true } : { action: 'state' }
      return normalizeState((await call(payload, options.signal)).state)
    },
    async start(request, retryOf) {
      return normalizeState(
        (await call({ action: 'start', request, ...(retryOf === undefined ? {} : { retryOf }) })).state,
      )
    },
    async retry(id, options) {
      return normalizeState(
        (await call({ action: 'retry', id, ...(options?.retryAll === true ? { retryAll: true } : {}) })).state,
      )
    },
    async cancel(id) {
      return normalizeState((await call({ action: 'cancel', id })).state)
    },
    async optimize(prompt, kind) {
      const result = await call({ action: 'optimize', prompt, kind })
      if (typeof result.prompt !== 'string') throw new ActionError('invalid-response', 'Host 没有返回优化结果。')
      return result.prompt
    },
    async remove(id, signal) {
      return normalizeState((await call({ action: 'delete', id }, signal)).state)
    },
    async removeMany(ids, signal) {
      return normalizeState((await call({ action: 'deleteMany', ids }, signal)).state)
    },
    async clear(signal) {
      return normalizeState((await call({ action: 'clear' }, signal)).state)
    },
    async models(signal) {
      const result = await call({ action: 'models' }, signal)
      if (result.models === undefined) throw new ActionError('invalid-response', 'Host 没有返回模型目录。')
      return result.models
    },
    async saveModels(models, signal) {
      const result = await call({ action: 'saveModels', models }, signal)
      if (result.models === undefined) throw new ActionError('invalid-response', 'Host 没有返回保存后的模型目录。')
      return result.models
    },
    async providers(signal) {
      const result = await call({ action: 'providers' }, signal)
      if (result.providers === undefined) throw new ActionError('invalid-response', 'Host 没有返回供应商配置。')
      return result.providers
    },
    async saveProviders(providers, defaults, signal) {
      const result = await call(
        {
          action: 'saveProviders',
          providers,
          ...(defaults?.image === undefined ? {} : { defaultImageModel: defaults.image }),
          ...(defaults?.video === undefined ? {} : { defaultVideoModel: defaults.video }),
        },
        signal,
      )
      if (result.providers === undefined) throw new ActionError('invalid-response', 'Host 没有返回保存后的供应商配置。')
      return result.providers
    },
    async setProviderKey(id, role, value, signal) {
      const result = await call({ action: 'setProviderKey', id, role, value }, signal)
      if (result.providers === undefined) throw new ActionError('invalid-response', 'Host 没有返回供应商配置。')
      return result.providers
    },
    async testProvider(id, live, signal) {
      const result = await call({ action: 'testProvider', id, ...(live === true ? { live: true } : {}) }, signal)
      if (result.test === undefined) throw new ActionError('invalid-response', 'Host 没有返回测试结果。')
      return result.test
    },
  }
}
