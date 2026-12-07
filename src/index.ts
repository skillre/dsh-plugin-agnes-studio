/**
 * Host entry of Agnes Studio.
 *
 * Ownership split: this half owns the API key resolution, the generation store,
 * the upstream calls, the two Connection routes and the model catalog settings;
 * the Client half owns only view state (which tab, the form draft, the in-flight
 * spinner). Everything registered here belongs to this plugin's Fiber, so
 * stopping or updating the row releases the routes, the tools and the store
 * handle with no residue.
 *
 * Key resolution order, per operation rather than cached at mount, so a rotated
 * key reaches the next request without a restart:
 * 1. the DSH credentials service record named by `credentialRef`;
 * 2. the environment variable named by `apiKeyEnv`;
 * 3. nothing — reported as `not-configured`, never as an empty Bearer token.
 *
 * ## Live model catalog
 *
 * `models` is a VOLATILE config field. Saving the catalog from DSH settings
 * commits it into the running references without remounting the row (see
 * `config.ts`), and the loader then emits `loader/volatile-update` to this
 * Fiber. Two things follow, both handled below: every request validates against
 * a getter over the live reference, and the model-facing tools are re-registered
 * so their `enum`s describe the new catalog too.
 */

import type { Context } from '@deepseek-ai/cordis'
import { homedir } from 'node:os'
import { Config, createModelResolver, modelsGet, resolveConfig, resolveDataDir } from './config.js'
import type { StudioConfig } from './config.js'
import { notConfigured, StudioError } from './errors.js'
import { createRuntime, type KeyResolver, type ModelSettingsPort } from './runtime.js'
import { openStore } from './store.js'
import { createExecuteRoute, createMediaRoute } from './transport.js'
import type { HostConnection } from './transport.js'
import { registerAgentTools, type Disposer } from './tools.js'
import { BUILTIN_MODELS, LIMITS, modelConfigToSpecs, type KeySource, type ModelConfig, type ModelSpec, type ModelsConfig } from './types.js'

export { Config, resolveConfig, modelsGet, createModelResolver }
export { createRuntime } from './runtime.js'
export { openStore } from './store.js'
export { createClient, buildImageBody, buildVideoBody, validateRequest, sniffMediaType } from './agnes.js'
export { StudioError } from './errors.js'
export const name = 'skillre-agnes-studio'

declare module '@deepseek-ai/cordis' {
  interface Events {
    /**
     * A volatile config value was committed into the running Fiber.
     *
     * Dispatched to the owning Fiber only, with the changed config paths; every
     * value is already committed when it fires.
     */
    'loader/volatile-update'(paths: readonly (readonly string[])[]): void
  }
}

/**
 * Required services. `connection` provides the authenticated Client routes; it
 * is a hard dependency so a profile without it fails loudly instead of mounting
 * a panel that can never be reached.
 */
export const inject = ['connection']

/** Read an optional Cordis service without declaring it required. */
function service<T>(ctx: Context, key: string): T | undefined {
  return ctx.get(key) as T | undefined
}

/** The credential service face this plugin uses. */
interface Credentials {
  resolve(ref: string): Promise<{ value: string; source: string } | undefined>
}

/**
 * The credential service may be supplied as a value or as a getter.
 *
 * A getter lets `apply` resolve it per operation instead of capturing whatever existed
 * at mount time: a credentials service mounted after this row would otherwise be
 * invisible for the plugin's whole lifetime, hiding a GUI-set key.
 */
type CredentialsAccess = Credentials | (() => Credentials | undefined) | undefined

/** The attachment service face the image tool uses. */
interface Attachments {
  saveImage(input: { data: Uint8Array; mediaType: string; name?: string }): Promise<unknown>
}

/** One live settings descriptor, as the settings service describes it. */
interface SettingsDescriptor {
  readonly ns: string
  readonly revision: number
  readonly value: unknown
}

/** The settings service face this plugin uses (DSH `settings`). */
interface SettingsService {
  readonly writable: boolean
  describe(options?: { redactSecrets?: boolean }): SettingsDescriptor[]
  update(ns: string, patch: object, expectedRevision?: number): Promise<void>
}

/**
 * The profile entry this plugin row is loaded from.
 *
 * `id` is PATH-QUALIFIED for a row inserted by a bundle patch (for example
 * `include:skillre-agnes-studio`), while DSH's settings service keys its
 * namespaces by the row's own `options.id`. Both are needed: the latter is what
 * `describe()` / `update()` address, the former identifies the entry.
 */
interface LoaderEntry {
  readonly id: string
  readonly options?: { readonly id?: string }
}

/** The settings namespace (and profile row id) for one entry. */
function entryNamespace(entry: LoaderEntry): string {
  return entry.options?.id ?? entry.id
}

/** The config editor face used when the settings service is absent. */
interface ConfigEditor {
  edit(
    entry: unknown,
    change: (current: Record<string, unknown>, inherited: Record<string, unknown>) => Record<string, unknown>,
  ): Promise<void>
}

/**
 * Build the key resolver for one configuration.
 *
 * The credentials service is consulted first because it is the managed store a
 * user can write through the GUI; the environment is the documented fallback for
 * a headless profile. A blank value counts as absent at both layers, so a stray
 * empty variable cannot masquerade as a configured key.
 */
export function createKeyResolver(config: StudioConfig, credentials: CredentialsAccess, env: NodeJS.ProcessEnv): KeyResolver {
  return async () => {
    const store = typeof credentials === 'function' ? credentials() : credentials
    if (store !== undefined) {
      try {
        const resolved = await store.resolve(config.credentialRef)
        if (resolved !== undefined && resolved.value.trim() !== '') {
          return { key: resolved.value.trim(), source: 'credential' as KeySource }
        }
      } catch {
        // A failing credential store must not hide a working environment key.
      }
    }
    const fromEnv = env[config.apiKeyEnv]?.trim()
    if (fromEnv !== undefined && fromEnv !== '') return { key: fromEnv, source: 'environment' as KeySource }
    throw notConfigured()
  }
}

/** Whether a resolved key exists, without leaking the value. */
async function configured(resolve: KeyResolver): Promise<boolean> {
  try {
    const resolved = await resolve()
    return resolved.key !== ''
  } catch {
    return false
  }
}

/** Locate this row's own settings descriptor, without trusting its position. */
function ownDescriptor(settings: SettingsService, entryId: string): SettingsDescriptor | undefined {
  return settings.describe({ redactSecrets: true }).find((descriptor) => descriptor.ns === entryId)
}

/**
 * Build the settings port for the model catalog.
 *
 * The DSH settings service is the intended writer: it validates against the
 * plugin's Config schema, persists the profile override, and commits a
 * volatile-only change into the running Fiber. `configEditor` is the fallback
 * for a deployment that mounts the editor but not the forms service; it produces
 * the same Loader update, so a volatile-only save still applies live.
 */
export function createModelSettings(
  ctx: Context,
  entry: LoaderEntry | undefined,
  readModels: () => readonly ModelSpec[],
  isCustom: () => boolean,
): ModelSettingsPort {
  const read = async (): Promise<ModelsConfig> => {
    const settings = service<SettingsService>(ctx, 'settings')
    const editor = entry === undefined ? undefined : service<ConfigEditor>(ctx, 'configEditor')
    const writable = settings !== undefined ? settings.writable !== false : editor !== undefined
    return {
      models: readModels(),
      builtin: BUILTIN_MODELS,
      custom: isCustom(),
      writable,
      ...(writable ? {} : { writeError: '当前 profile 不可写，模型目录只能通过配置文件修改。' }),
    }
  }

  /** Validate a candidate list before it reaches the schema, for a good message. */
  const assertUsable = (models: readonly ModelConfig[]): void => {
    const { errors } = modelConfigToSpecs(models)
    if (errors.length === 0) return
    throw new StudioError('invalid-parameter', `模型目录不合法：${errors.slice(0, 4).join(' ')}`, { issues: errors.slice(0, 8) })
  }

  const save = async (models: readonly ModelConfig[] | null): Promise<ModelsConfig> => {
    if (models !== null) assertUsable(models)
    const next = models === null ? [] : models
    if (entry === undefined) {
      throw new StudioError('storage-failed', '找不到当前插件的配置行，无法保存模型目录。请从 DSH 插件设置中修改。')
    }
    const settings = service<SettingsService>(ctx, 'settings')
    if (settings !== undefined) {
      if (settings.writable === false) {
        throw new StudioError('storage-failed', '当前 profile 不可写，无法保存模型目录。')
      }
      // Passing the revision read just now turns a concurrent edit into a clear
      // conflict instead of silently overwriting it.
      const ns = entryNamespace(entry)
      const descriptor = ownDescriptor(settings, ns)
      try {
        await settings.update(ns, { models: next }, descriptor?.revision)
      } catch (error) {
        // A schema/SettingsConflictError message is useful to the user; wrapping
        // it keeps the transport from replacing it with a generic internal error.
        throw new StudioError('storage-failed', `保存模型目录失败：${error instanceof Error ? error.message : String(error)}`)
      }
    } else {
      const editor = service<ConfigEditor>(ctx, 'configEditor')
      if (editor === undefined) {
        throw new StudioError('storage-failed', '当前部署没有挂载 DSH 设置服务，无法保存模型目录。')
      }
      // Both writers funnel through the Loader, so a volatile-only change still
      // updates the running Fiber without a restart.
      try {
        await editor.edit(entry, (current) => ({ ...current, models: next }))
      } catch (error) {
        throw new StudioError('storage-failed', `保存模型目录失败：${error instanceof Error ? error.message : String(error)}`)
      }
    }
    return read()
  }

  return { read, save }
}

export function apply(ctx: Context, rawConfig: Partial<StudioConfig> = {}): void {
  const config = resolveConfig(rawConfig)
  const connection = service<HostConnection>(ctx, 'connection')
  if (!connection?.fetch?.register) throw new Error('Agnes Studio requires the current DSH Connection exact Fetch-route registry.')

  // Lazy: the credentials service is looked up per operation, so a late mount
  // and a rotated key both reach the next request.
  const resolveKey = createKeyResolver(config, () => service<Credentials>(ctx, 'credentials'), process.env)
  const dataDir = resolveDataDir(config.dataDir, process.env, homedir())

  // The LIVE catalog getter, not the resolved snapshot: a settings save mutates
  // the volatile reference in place and the next call must observe it.
  const rawModels = modelsGet(rawConfig)
  const resolveModels = createModelResolver(rawModels)
  const modelsCustom = (): boolean => rawModels().length > 0

  // The store opens lazily: a storage failure is reported on the first request
  // instead of preventing the plugin from mounting at all.
  const storeReady = openStore(dataDir, config.historyLimit)
  storeReady.catch((error: unknown) => {
    ctx.logger?.error?.(`agnes-studio: could not open the generation store: ${error instanceof Error ? error.message : String(error)}`)
  })

  const entry = (ctx.fiber as unknown as { entry?: LoaderEntry }).entry
  const modelSettings = createModelSettings(ctx, entry, () => resolveModels(), modelsCustom)

  const runtime = createRuntime({
    store: {
      // Delegate to the opened store; every method awaits the same promise so a
      // failed open surfaces once, at the first real call.
      list: async () => (await storeReady).list(),
      append: async (generation, bytes, mediaType) => (await storeReady).append(generation, bytes, mediaType),
      remove: async (id) => (await storeReady).remove(id),
      clear: async () => (await storeReady).clear(),
      readMedia: async (id) => (await storeReady).readMedia(id),
      mediaPath: async (id) => (await storeReady).mediaPath(id),
    },
    baseUrl: config.baseUrl,
    resolveKey,
    imageTimeoutMs: config.imageTimeoutMs,
    videoTimeoutMs: config.videoTimeoutMs,
    pollIntervalMs: config.pollIntervalMs,
    maxMediaBytes: LIMITS.maxMediaBytes,
    retryAttempts: config.retryAttempts,
    retryBaseDelayMs: config.retryBaseDelayMs,
    retryMaxDelayMs: config.retryMaxDelayMs,
    models: resolveModels,
    modelsCustom,
    modelSettings,
  })

  // A missing key is a configuration state the panel explains, not a mount
  // failure: the plugin must mount so the user can see WHY it cannot generate.
  void configured(resolveKey).then((ready) => {
    if (!ready) ctx.logger?.info?.('agnes-studio: no Agnes API key configured yet; the panel will show how to set it.')
  })

  ctx.effect(() => connection.fetch.register(createExecuteRoute(runtime)), 'skillre-agnes-studio client route')
  ctx.effect(() => connection.fetch.register(createMediaRoute(runtime)), 'skillre-agnes-studio media route')

  // Background jobs belong to this Fiber: stopping or updating the plugin row
  // must abort them instead of leaving detached fetches running against a
  // registry nothing can reach any more.
  ctx.effect(() => () => runtime.dispose(), 'skillre-agnes-studio background jobs')

  // The plugin ships its own Settings page, so the schema-derived auto page is
  // suppressed for this row. The optional child context waits for the settings
  // service: a headless profile simply never runs it.
  ctx.inject(['settings'], (settingsCtx: Context) => {
    settingsCtx.effect(
      () =>
        // The policy is keyed by the FIBER it describes: this plugin row's own
        // fiber, not the short-lived child created by `ctx.inject`.
        service<{ configure(input: { auto: boolean }, owner?: unknown): Disposer }>(settingsCtx, 'settings')?.configure(
          { auto: false },
          ctx.fiber,
        ) ?? (() => undefined),
      'skillre-agnes-studio settings page policy',
    )
  })

  if (config.enableTools) {
    let disposeTools: Disposer = () => undefined

    /**
     * (Re)register the model tools for the current catalog.
     *
     * A volatile catalog change does not remount the Fiber, so the previous
     * `enum`s would otherwise describe models the user just removed or omit ones
     * just added. Swapping the registration is cheap and keeps tool calls and
     * the panel on the same catalog.
     */
    const syncTools = (): void => {
      disposeTools()
      disposeTools = () => undefined
      try {
        disposeTools = registerAgentTools(
          ctx,
          runtime,
          () => service<Attachments>(ctx, 'attachments'),
          () => resolveModels(),
        )
      } catch (error) {
        ctx.logger?.error?.(`agnes-studio: failed to register the model tools: ${error instanceof Error ? error.message : String(error)}`)
      }
    }

    // Wait for the tool registry instead of reading it once: a profile that
    // mounts tools after this row would otherwise never see the two tools, with
    // no log line explaining why.
    ctx.inject(['tools'], (toolsCtx: Context) => {
      toolsCtx.effect(
        () => {
          syncTools()
          return () => {
            disposeTools()
            disposeTools = () => undefined
          }
        },
        'skillre-agnes-studio model tools',
      )
    })

    // The volatile event is dispatched to THIS Fiber only, so this listener must
    // live on the plugin's own context, not on the injected child's context.
    ctx.effect(
      () =>
        ctx.on('loader/volatile-update', (paths: readonly (readonly string[])[]) => {
          // Today only the catalog is volatile, and only that swap needs new
          // tool schemas; the path check keeps a future volatile field from
          // re-registering tools it does not affect.
          if (!paths.some((path) => path[0] === 'models')) return
          syncTools()
        }),
      'skillre-agnes-studio model tool reload',
    )
  }
}
