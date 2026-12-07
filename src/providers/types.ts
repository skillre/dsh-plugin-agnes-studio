/**
 * The driver contract: everything a provider protocol adapter needs, and
 * everything the runtime is allowed to know about one.
 *
 * A driver owns its protocol: endpoints, auth, body fields, polling, response
 * parsing and downloading. The runtime owns the task lifecycle: job registry,
 * retries, cancellation, storage and history. That split is what lets a new
 * vendor be added as one file without touching the runtime.
 *
 * These types are Host-only. The Client half never imports them; it speaks the
 * lossless wire types in `../types.js`.
 */

import type { FetchLike as AgnesFetchLike, ImageOutcome, OptimizePromptRequest, VideoOutcome } from '../agnes.js'
import type {
  DriverAuthInfo,
  GenerationRequest,
  ImageRequest,
  MediaKind,
  ModelSpec,
  ProviderAuthKind,
  ProviderConfig,
  ProviderModelConfig,
  VideoRequest,
} from '../types.js'

/** Injected HTTP callable, shared with the existing Agnes client. */
export type FetchLike = AgnesFetchLike

/** The secrets resolved for one provider operation. Never logged or returned. */
export interface DriverSecrets {
  readonly apiKey: string
  readonly secretKey?: string
}

/**
 * A provider configuration after driver defaults are applied.
 *
 * This is the runtime's unit of routing: `id` selects the record field, `driver`
 * selects the protocol, `models` are already normalized with `providerId`/`key`.
 */
export interface ResolvedProvider {
  readonly id: string
  readonly label: string
  readonly driver: string
  readonly baseUrl: string
  readonly enabled: boolean
  readonly apiKeyEnv: string
  readonly secretKeyEnv: string
  readonly authType: ProviderAuthKind
  readonly headerName: string
  readonly headerPrefix: string
  readonly queryParam: string
  readonly allowPrivate: boolean
  /** Parsed static headers (non-secret). */
  readonly headers: Readonly<Record<string, string>>
  /** Parsed driver-specific parameters. */
  readonly params: Readonly<Record<string, unknown>>
  readonly timeoutMs: number
  readonly models: readonly ModelSpec[]
  /** The raw stored config, for tests and diagnostics. */
  readonly raw: ProviderConfig
}

/** Everything one driver call receives beyond the request itself. */
export interface DriverEnv {
  readonly provider: ResolvedProvider
  readonly secrets: DriverSecrets
  readonly fetchImpl: FetchLike
  readonly sleep: (ms: number, signal?: AbortSignal) => Promise<void>
  readonly imageTimeoutMs: number
  readonly videoTimeoutMs: number
  readonly pollIntervalMs: number
  readonly maxMediaBytes: number
  /** The caller's cancellation signal (tool execution / job controller). */
  readonly signal?: AbortSignal
  /** Structured diagnostics; implementations must never pass secrets. */
  readonly log: (event: string, fields?: Record<string, unknown>) => void
  /** Shared bounded download for result URLs. */
  readonly download: (url: string, options?: { readonly timeoutMs?: number; readonly signal?: AbortSignal; readonly headers?: Readonly<Record<string, string>> }) => Promise<Uint8Array>
  /** Parsed model-level extra request fields. */
  readonly extra: Readonly<Record<string, unknown>>
}

/** Per-call options kept for signature compatibility with the Agnes client. */
export interface DriverCallOptions {
  readonly signal?: AbortSignal | undefined
}

/**
 * The per-operation client a driver creates.
 *
 * Shaped like the existing Agnes client so the legacy implementation can be
 * reused verbatim; new drivers implement the same two generation methods and
 * return downloaded bytes, which keeps the runtime provider-agnostic.
 */
export interface ProviderClient {
  generateImage(request: ImageRequest, options?: DriverCallOptions): Promise<ImageOutcome>
  generateVideo(request: VideoRequest, options?: DriverCallOptions): Promise<VideoOutcome>
  /** Probe the upstream model list; never throws. */
  listModels?(options?: DriverCallOptions): Promise<{ models: readonly string[]; error?: string }>
  /** Optional prompt rewrite; only drivers that own a text model implement it. */
  optimizePrompt?(request: OptimizePromptRequest, options?: DriverCallOptions): Promise<string>
  /** Optional cheap authenticated probe used by the Settings page. */
  probe?(options?: DriverCallOptions): Promise<{ ok: boolean; message: string }>
}

/** Validate one request against one provider-scoped model, or throw. */
export type RequestValidator = (request: GenerationRequest, model: ModelSpec) => void

/** One provider protocol adapter. */
export interface MediaDriver {
  readonly id: string
  readonly label: string
  readonly kinds: readonly MediaKind[]
  readonly auth: DriverAuthInfo
  readonly defaultBaseUrl: string
  readonly defaultTimeoutMs: number
  /** Prefilled models for the add-provider wizard. */
  readonly defaultModels: readonly ProviderModelConfig[]
  /** Create the client for one operation (secrets and timeouts are per call). */
  createClient(env: DriverEnv): ProviderClient
}

/** A driver plus the catalog metadata the Settings page needs. */
export interface RegisteredDriver {
  readonly driver: MediaDriver
}

/** The built-in driver registry face the runtime depends on. */
export interface DriverRegistry {
  get(id: string): MediaDriver | undefined
  list(): readonly MediaDriver[]
}
