/**
 * Plugin configuration.
 *
 * Schemastery is the loader-facing schema: DSH resolves a row's `config` through
 * it before `apply` runs, so every tunable value has a declared default and an
 * out-of-range value fails loudly at mount time instead of surfacing later as a
 * confusing HTTP error.
 *
 * The API key is deliberately NOT a config field: it is a secret, so it is read
 * through the credentials service (or the documented environment variable) at
 * each operation, which also means a rotated key takes effect without a restart.
 *
 * ## Why `models` is volatile
 *
 * The model catalog is edited from the Agnes Studio Settings section at runtime.
 * An ordinary config field would restart the plugin row on every save — tearing
 * down the Connection routes and aborting in-flight generations — so the field
 * is declared `.volatile()`. DSH's settings service only exposes volatile fields
 * to forms, commits a volatile-only change into the running references without a
 * remount, and dispatches `loader/volatile-update` so this plugin can re-register
 * its model-facing tools with the new catalog.
 *
 * An empty list is the sentinel for "use the shipped catalog", so Reset is one
 * write rather than a frozen copy of today's defaults.
 */

import Schema from '@deepseek-ai/schemastery'
import { BUILTIN_MODELS, MAX_CONFIGURED_MODELS, MAX_MODEL_IMAGES, type ModelConfig, type ModelSpec, normalizeModels } from './types.js'

/** Effective plugin configuration after schema resolution. */
export interface StudioConfig {
  /** Base URL of the Agnes API, without a trailing slash. */
  baseUrl: string
  /** Credential reference name resolved through `ctx.credentials`. */
  credentialRef: string
  /** Environment variable consulted when the credential store is empty. */
  apiKeyEnv: string
  /**
   * Directory holding the generation index and generated media.
   *
   * Empty means "follow the DSH home", resolved at mount time from `DSH_HOME`.
   * A hard-coded `~/.dsh` default would escape an isolated or alternate DSH
   * home — which is exactly how a test profile ends up writing into the user's
   * real data directory, or failing because that path is outside its sandbox.
   */
  dataDir: string
  /** Register the `agnes_image` and `agnes_video` model tools. */
  enableTools: boolean
  /**
   * The user-configured model catalog.
   *
   * Resolved here as a plain array for tests and for one-shot reads; the LIVE
   * reference inside a running plugin is read through {@link modelsGet}, because
   * the loader replaces a volatile value in place and this interface describes
   * the snapshot, not the reference.
   *
   * Empty means "use {@link BUILTIN_MODELS}".
   */
  models: readonly ModelConfig[]
  /** How many generations to keep; older ones are evicted. */
  historyLimit: number
  /** Image generation timeout in milliseconds. */
  imageTimeoutMs: number
  /** Whole video-task timeout in milliseconds, including queue wait. */
  videoTimeoutMs: number
  /** Poll interval for video tasks in milliseconds. */
  pollIntervalMs: number
  /**
   * Total attempts one continuous retry may make, counting the first try.
   *
   * The free video queue answers `video_queue_full` for minutes at a time, so a
   * single manual retry usually lands in the same full queue and the user ends up
   * clicking retry again and again. Continuous retry moves that waiting loop onto
   * the Host, where it can outlive the panel. 1 disables it.
   */
  retryAttempts: number
  /** Delay before the second attempt, doubling per attempt. */
  retryBaseDelayMs: number
  /** Ceiling for that exponential backoff. */
  retryMaxDelayMs: number
}

/** One model entry as the settings form edits it. */
export const ModelConfigSchema = Schema.object({
  // A non-empty id is the only field a hand-written patch must supply: the
  // value is sent to the upstream verbatim, so it cannot be guessed.
  id: Schema.string().required(),
  kind: Schema.union([Schema.const('image'), Schema.const('video')]).default('image'),
  label: Schema.string().default(''),
  note: Schema.string().default(''),
  sizes: Schema.array(Schema.string()).default([]),
  ratios: Schema.array(Schema.string()).default([]),
  modes: Schema.array(Schema.string()).default([]),
  seconds: Schema.array(Schema.number()).default([]),
  maxImages: Schema.number().min(0).max(MAX_MODEL_IMAGES).step(1).default(8),
  supportsVideoReference: Schema.boolean().default(false),
  supportsAudioReference: Schema.boolean().default(false),
})

/**
 * The schema DSH resolves a `skillre-agnes-studio` row's config through.
 *
 * The cast states the one intentionally invisible detail: `models` resolves to a
 * live volatile reference, while {@link StudioConfig} declares the plain
 * snapshot callers read after {@link resolveConfig}. Everything else is exact.
 */
export const Config = Schema.object({
  baseUrl: Schema.string().default('https://apihub.agnes-ai.com/v1'),
  credentialRef: Schema.string().default('AGNES_API_KEY'),
  apiKeyEnv: Schema.string().default('AGNES_API_KEY'),
  dataDir: Schema.string().default(''),
  enableTools: Schema.boolean().default(true),
  // `.volatile()` is the whole live-settings mechanism; see the module comment.
  models: Schema.array(ModelConfigSchema).max(MAX_CONFIGURED_MODELS).default([]).volatile(),
  historyLimit: Schema.number().min(10).max(1000).step(1).default(200),
  imageTimeoutMs: Schema.number().min(10_000).max(600_000).step(1000).default(360_000),
  videoTimeoutMs: Schema.number().min(30_000).max(1_800_000).step(1000).default(900_000),
  pollIntervalMs: Schema.number().min(500).max(15_000).step(100).default(2000),
  retryAttempts: Schema.number().min(1).max(20).step(1).default(5),
  retryBaseDelayMs: Schema.number().min(1_000).max(300_000).step(1_000).default(15_000),
  retryMaxDelayMs: Schema.number().min(1_000).max(900_000).step(1_000).default(180_000),
}) as unknown as Schema<StudioConfig>

/** The minimal shape of a loader volatile reference; duck-typed deliberately. */
export interface VolatileLike<T> {
  get(): T
}

/** Whether a value is a loader volatile reference. */
export function isVolatileLike<T = unknown>(value: unknown): value is VolatileLike<T> {
  return value !== null && typeof value === 'object' && typeof (value as { get?: unknown }).get === 'function'
}

/** Read the current plain catalog out of a resolved (possibly volatile) config. */
function readModelInputs(value: unknown): readonly ModelConfig[] {
  const raw = isVolatileLike<readonly ModelConfig[] | undefined>(value) ? value.get() : value
  return Array.isArray(raw) ? (raw as readonly ModelConfig[]) : []
}

/** Resolve raw row config, keeping the declared defaults authoritative. */
export function resolveConfig(raw: unknown = {}): StudioConfig {
  // The Loader hands `apply` an ALREADY-resolved config, where `models` is a
  // live volatile reference. Feeding that object back through Schemastery would
  // fail ("expected array but got object"), so the reference is unwrapped first
  // and re-validated as its plain value; the caller keeps the reference through
  // `modelsGet` when it needs live updates.
  const input: Record<string, unknown> = { ...(raw as Record<string, unknown>) }
  input['models'] = readModelInputs(input['models'])
  // Schemastery fills every declared default, so the resolved value always
  // carries the full shape; the cast states that instead of re-declaring it.
  const resolved = Config(input as unknown as StudioConfig) as unknown as StudioConfig & { models: unknown }
  return {
    ...resolved,
    baseUrl: resolved.baseUrl.replace(/\/+$/, ''),
    models: readModelInputs(resolved.models),
  }
}

/**
 * Read the LIVE model catalog getter for one resolved config.
 *
 * The loader mutates a volatile value in place when the user saves a new list
 * from DSH settings, so this returns a getter over that reference: every call
 * observes the current catalog without re-resolving anything. A plain array
 * (unit tests, a host that passed an unresolved config) is served as a stable
 * snapshot.
 */
export function modelsGet(raw: unknown): () => readonly ModelConfig[] {
  const value = (raw as Record<string, unknown> | null | undefined)?.['models']
  if (isVolatileLike<readonly ModelConfig[] | undefined>(value)) {
    return () => {
      const current = value.get()
      return Array.isArray(current) ? current : []
    }
  }
  const plain = Array.isArray(value) ? (value as readonly ModelConfig[]) : []
  return () => plain
}

/** Build a cached normalizer over one live catalog getter. */
export function createModelResolver(get: () => readonly ModelConfig[]): () => readonly ModelSpec[] {
  let cachedRaw: readonly ModelConfig[] | undefined
  let cached: readonly ModelSpec[] = BUILTIN_MODELS
  return () => {
    const raw = get()
    // The loader hands out a stable reference until a save replaces it, so an
    // identity check turns the per-request call into a no-op in steady state.
    if (raw !== cachedRaw) {
      cachedRaw = raw
      cached = normalizeModels(raw)
    }
    return cached
  }
}

/** Expand a leading `~` against the user's home directory. */
export function expandHome(path: string, home: string): string {
  if (path === '~') return home
  if (path.startsWith('~/')) return `${home}/${path.slice(2)}`
  return path
}

/**
 * Resolve the data directory for one deployment.
 *
 * Order: an explicit `dataDir` wins; otherwise the directory follows `DSH_HOME`
 * when the harness sets it, and only then falls back to `~/.dsh`. Following the
 * harness home is what keeps an isolated profile's data inside that profile
 * instead of in the user's real installation.
 */
export function resolveDataDir(configured: string, env: NodeJS.ProcessEnv, home: string): string {
  if (configured.trim() !== '') return expandHome(configured.trim(), home)
  const dshHome = env['DSH_HOME']?.trim()
  if (dshHome !== undefined && dshHome !== '') return `${dshHome.replace(/\/+$/, '')}/agnes-studio`
  return `${home}/.dsh/agnes-studio`
}
