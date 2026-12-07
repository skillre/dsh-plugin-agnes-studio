/**
 * Host entry of Media Studio.
 *
 * Ownership split: this half owns provider/model configuration, secret
 * resolution, the generation store, the upstream calls through drivers, the two
 * Connection routes and the agent tools; the Client half owns only view state.
 *
 * Key resolution is per operation, through the DSH credentials service with the
 * documented environment fallback, so a rotated key reaches the next request
 * without a restart.
 *
 * ## Live configuration
 *
 * `providers`, `defaultImageModel`, `defaultVideoModel` and the legacy `models`
 * are VOLATILE config fields. Saving from DSH settings commits into the running
 * references without remounting the row (see `config.ts`), and the loader emits
 * `loader/volatile-update` to this Fiber. Two things follow: every request
 * resolves through a getter over the live references, and the model-facing tools
 * are re-registered so their enums describe the new catalog.
 */

import type { Context } from '@deepseek-ai/cordis'
import { homedir } from 'node:os'
import { Config, createModelResolver, defaultModelGet, modelsGet, providersGet, resolveConfig, resolveDataDir } from './config.js'
import type { StudioConfig } from './config.js'
import { keyMissing, notConfigured, StudioError } from './errors.js'
import { createRuntime, type ModelSettingsPort, type ProviderSecretResolver } from './runtime.js'
import { createProviderSettings, type ProviderSettingsPort, type ProviderSettingsStore } from './providerSettings.js'
import { resolveCatalog, type Catalog } from './providers/catalog.js'
import { createDriverRegistry } from './providers/registry.js'
import type { DriverRegistry, ResolvedProvider } from './providers/types.js'
import { registerProviderSkill } from './skill.js'
import { openStore } from './store.js'
import { createExecuteRoute, createMediaRoute } from './transport.js'
import type { HostConnection } from './transport.js'
import { registerAgentTools, type Disposer } from './tools.js'
import {
  BUILTIN_MODELS,
  LIMITS,
  modelConfigToSpecs,
  type KeySource,
  type ModelConfig,
  type ModelSpec,
  type ModelsConfig,
  type ProviderConfig,
  type ProviderKeyStatus,
  type ProvidersConfig,
} from './types.js'

export { Config, resolveConfig, modelsGet, providersGet, createModelResolver, defaultModelGet }
export { createRuntime } from './runtime.js'
export { openStore } from './store.js'
export { createClient, buildImageBody, buildVideoBody, validateRequest, sniffMediaType } from './agnes.js'
export { createDriverRegistry } from './providers/registry.js'
export { createProviderSettings } from './providerSettings.js'
export { StudioError } from './errors.js'
export const name = 'skillre-agnes-studio'

declare module '@deepseek-ai/cordis' {
  interface Events {
    'loader/volatile-update'(paths: readonly (readonly string[])[]): void
  }
}

/** Required services: Connection provides the authenticated Client routes. */
export const inject = ['connection']

/** Read an optional Cordis service without declaring it required. */
function service<T>(ctx: Context, key: string): T | undefined {
  return ctx.get(key) as T | undefined
}

/** The credential service face this plugin uses. */
interface Credentials {
  resolve(ref: string): Promise<{ value: string; source: string } | undefined>
  describe(ref: string): Promise<{ configured: boolean; source?: string; writable: boolean; masked?: string }>
  set(ref: string, value: string): Promise<void>
  unset(ref: string): Promise<void>
}

type CredentialsAccess = (() => Credentials | undefined) | undefined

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

/** The profile entry this plugin row is loaded from. */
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

/** Locate this row's own settings descriptor, without trusting its position. */
function ownDescriptor(settings: SettingsService, entryId: string): SettingsDescriptor | undefined {
  return settings.describe({ redactSecrets: true }).find((descriptor) => descriptor.ns === entryId)
}

/**
 * The one settings writer used by both the provider settings port and the legacy
 * model catalog port.
 *
 * `settings.update` is the intended path (it validates against the Config schema
 * and commits volatile-only changes live); `configEditor` is the fallback for a
 * deployment that mounts the editor but not the forms service.
 */
interface SettingsWriter {
  readonly writable: boolean
  readonly writeError?: string
  update(patch: Record<string, unknown>): Promise<void>
}

/** Build the settings writer around this row. */
export function createSettingsWriter(ctx: Context, entry: LoaderEntry | undefined): SettingsWriter {
  const read = (): SettingsWriter => {
    const settings = service<SettingsService>(ctx, 'settings')
    const editor = service<ConfigEditor>(ctx, 'configEditor')
    const writable = settings !== undefined ? settings.writable !== false : editor !== undefined
    return {
      writable,
      ...(writable ? {} : { writeError: '当前 profile 不可写，配置只能通过 profile 文件修改。' }),
      async update(patch) {
        if (entry === undefined) throw new StudioError('storage-failed', '找不到当前插件的配置行，无法保存设置。')
        const settingsService = service<SettingsService>(ctx, 'settings')
        if (settingsService !== undefined) {
          if (settingsService.writable === false) throw new StudioError('storage-failed', '当前 profile 不可写，无法保存设置。')
          const ns = entryNamespace(entry)
          const descriptor = ownDescriptor(settingsService, ns)
          try {
            await settingsService.update(ns, patch, descriptor?.revision)
          } catch (error) {
            throw new StudioError('storage-failed', `保存设置失败：${error instanceof Error ? error.message : String(error)}`)
          }
          return
        }
        const editor = service<ConfigEditor>(ctx, 'configEditor')
        if (editor === undefined) throw new StudioError('storage-failed', '当前部署没有挂载 DSH 设置服务，无法保存设置。')
        try {
          await editor.edit(entry, (current) => ({ ...current, ...patch }))
        } catch (error) {
          throw new StudioError('storage-failed', `保存设置失败：${error instanceof Error ? error.message : String(error)}`)
        }
      },
    }
  }
  return read()
}

/** Build the provider secret resolver used per operation. */
export function createProviderSecretResolver(
  credentials: CredentialsAccess,
  env: NodeJS.ProcessEnv,
  registry: DriverRegistry,
): ProviderSecretResolver {
  const resolveRef = async (label: string, ref: string, required: boolean): Promise<{ value: string; source: KeySource } | undefined> => {
    if (ref === '') {
      if (required) throw keyMissing(label, '（未配置凭据引用名）')
      return undefined
    }
    const store = credentials?.()
    if (store !== undefined) {
      try {
        const resolved = await store.resolve(ref)
        if (resolved !== undefined && resolved.value.trim() !== '') {
          return { value: resolved.value.trim(), source: resolved.source === 'environment' ? 'environment' : 'credential' }
        }
      } catch {
        // A failing credential store must not hide a working environment key.
      }
    }
    const fromEnv = env[ref]?.trim()
    if (fromEnv !== undefined && fromEnv !== '') return { value: fromEnv, source: 'environment' }
    if (required) throw keyMissing(label, ref)
    return undefined
  }
  return async (provider) => {
    const driver = registry.get(provider.driver)
    const needsSecret = driver?.auth.secretRoles.includes('secretKey') === true || provider.secretKeyEnv !== ''
    const apiKey = await resolveRef(provider.label, provider.apiKeyEnv, true)
    if (apiKey === undefined) throw keyMissing(provider.label, provider.apiKeyEnv)
    const secretKey = needsSecret ? await resolveRef(provider.label, provider.secretKeyEnv, true) : undefined
    return {
      secrets: { apiKey: apiKey.value, ...(secretKey === undefined ? {} : { secretKey: secretKey.value }) },
      source: apiKey.source,
    }
  }
}

/**
 * The legacy single-key resolver, kept for compatibility.
 *
 * The provider system resolves one secret per provider operation; this wrapper
 * answers the old `{key, source}` shape for the legacy config fields so existing
 * tests and any external caller keep working.
 */
export function createKeyResolver(
  config: StudioConfig,
  credentials: unknown,
  env: NodeJS.ProcessEnv,
): () => Promise<{ key: string; source: KeySource }> {
  const access = (): Credentials | undefined => {
    if (typeof credentials === 'function') return (credentials as () => Credentials | undefined)()
    return credentials === undefined || credentials === null ? undefined : (credentials as Credentials)
  }
  const resolver = createProviderSecretResolver(access, env, { get: () => undefined, list: () => [] } as DriverRegistry)
  return async () => {
    try {
      const resolved = await resolver({
        id: 'agnes',
        label: 'Agnes AI',
        driver: 'agnes',
        apiKeyEnv: config.credentialRef.trim() !== '' ? config.credentialRef : config.apiKeyEnv,
        secretKeyEnv: '',
      })
      return { key: resolved.secrets.apiKey, source: resolved.source }
    } catch {
      throw notConfigured()
    }
  }
}

/** Build the provider settings port for this profile. */
export function createProviderPort(
  ctx: Context,
  entry: LoaderEntry | undefined,
  registry: DriverRegistry,
  readProviders: () => readonly ProviderConfig[],
  readDefaults: () => { readonly image: string; readonly video: string },
  readLegacy: () => { readonly baseUrl: string; readonly credentialRef: string; readonly apiKeyEnv: string; readonly models: readonly ModelConfig[] },
  resolveSecrets: ProviderSecretResolver,
): ProviderSettingsPort {
  const writer = createSettingsWriter(ctx, entry)
  const store: ProviderSettingsStore = { writable: writer.writable, ...(writer.writeError === undefined ? {} : { writeError: writer.writeError }), update: writer.update }
  return createProviderSettings({
    registry,
    store,
    readProviders,
    readDefaults,
    readLegacy,
    keyInfo: async (ref): Promise<ProviderKeyStatus> => {
      const credentials = service<Credentials>(ctx, 'credentials')
      if (credentials !== undefined) {
        try {
          const info = await credentials.describe(ref)
          if (info.configured) {
            return {
              configured: true,
              writable: info.writable,
              ...(info.source === undefined ? {} : { source: info.source }),
              ...(info.masked === undefined ? {} : { masked: info.masked }),
            }
          }
        } catch {
          // Fall through to the environment check below.
        }
      }
      const fromEnv = process.env[ref]
      return fromEnv !== undefined && fromEnv.trim() !== ''
        ? { configured: true, source: 'environment', writable: false }
        : { configured: false, writable: credentials !== undefined }
    },
    setKey: async (ref, value) => {
      const credentials = service<Credentials>(ctx, 'credentials')
      if (credentials === undefined) throw new StudioError('storage-failed', '当前部署没有挂载 DSH 凭据服务，无法保存密钥。')
      if (value === null) await credentials.unset(ref)
      else await credentials.set(ref, value)
    },
    resolveSecrets: async (provider) => (await resolveSecrets(provider)).secrets,
  })
}

/**
 * Build the legacy model catalog settings port.
 *
 * Kept for the old RPC actions and existing tests; new configuration goes through
 * the provider port. The empty list retains its documented "use the shipped
 * catalog" meaning.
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
  const assertUsable = (models: readonly ModelConfig[]): void => {
    const { errors } = modelConfigToSpecs(models)
    if (errors.length === 0) return
    throw new StudioError('invalid-parameter', `模型目录不合法：${errors.slice(0, 4).join(' ')}`, { issues: errors.slice(0, 8) })
  }
  const save = async (models: readonly ModelConfig[] | null): Promise<ModelsConfig> => {
    if (models !== null) assertUsable(models)
    const next = models === null ? [] : models
    if (entry === undefined) throw new StudioError('storage-failed', '找不到当前插件的配置行，无法保存模型目录。')
    const settings = service<SettingsService>(ctx, 'settings')
    if (settings !== undefined) {
      if (settings.writable === false) throw new StudioError('storage-failed', '当前 profile 不可写，无法保存模型目录。')
      const ns = entryNamespace(entry)
      try {
        await settings.update(ns, { models: next }, ownDescriptor(settings, ns)?.revision)
      } catch (error) {
        throw new StudioError('storage-failed', `保存模型目录失败：${error instanceof Error ? error.message : String(error)}`)
      }
    } else {
      const editor = service<ConfigEditor>(ctx, 'configEditor')
      if (editor === undefined) throw new StudioError('storage-failed', '当前部署没有挂载 DSH 设置服务，无法保存模型目录。')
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
  if (!connection?.fetch?.register) throw new Error('Media Studio requires the current DSH Connection exact Fetch-route registry.')

  const registry = createDriverRegistry()
  const resolveSecrets = createProviderSecretResolver(() => service<Credentials>(ctx, 'credentials'), process.env, registry)

  // Live references, not snapshots: a settings save mutates these in place.
  const readProviders = providersGet(rawConfig)
  const readDefaultImage = defaultModelGet(rawConfig, 'image')
  const readDefaultVideo = defaultModelGet(rawConfig, 'video')
  const rawModels = modelsGet(rawConfig)
  const resolveLegacyModels = createModelResolver(rawModels)

  /** Resolve the provider catalog, cached by reference identity. */
  let cachedCatalog: Catalog | undefined
  let cachedProviders: readonly ProviderConfig[] | undefined
  let cachedLegacyModels: readonly ModelConfig[] | undefined
  let cachedImage = ''
  let cachedVideo = ''
  const catalog = (): Catalog => {
    const providers = readProviders()
    const legacyModels = rawModels()
    const image = readDefaultImage()
    const video = readDefaultVideo()
    if (
      cachedCatalog !== undefined &&
      providers === cachedProviders &&
      legacyModels === cachedLegacyModels &&
      image === cachedImage &&
      video === cachedVideo
    ) {
      return cachedCatalog
    }
    cachedCatalog = resolveCatalog({
      providers,
      defaultImageModel: image,
      defaultVideoModel: video,
      legacy: {
        baseUrl: config.baseUrl,
        credentialRef: config.credentialRef,
        apiKeyEnv: config.apiKeyEnv,
        models: legacyModels,
      },
      registry,
    })
    cachedProviders = providers
    cachedLegacyModels = legacyModels
    cachedImage = image
    cachedVideo = video
    return cachedCatalog
  }

  const dataDir = resolveDataDir(config.dataDir, process.env, homedir())
  const storeReady = openStore(dataDir, config.historyLimit)
  storeReady.catch((error: unknown) => {
    ctx.logger?.error?.(`media-studio: could not open the generation store: ${error instanceof Error ? error.message : String(error)}`)
  })

  const entry = (ctx.fiber as unknown as { entry?: LoaderEntry }).entry

  const providerSettings = createProviderPort(
    ctx,
    entry,
    registry,
    readProviders,
    () => ({ image: readDefaultImage(), video: readDefaultVideo() }),
    () => ({ baseUrl: config.baseUrl, credentialRef: config.credentialRef, apiKeyEnv: config.apiKeyEnv, models: rawModels() }),
    resolveSecrets,
  )

  const runtime = createRuntime({
    store: {
      list: async () => (await storeReady).list(),
      append: async (generation, bytes, mediaType) => (await storeReady).append(generation, bytes, mediaType),
      remove: async (id) => (await storeReady).remove(id),
      removeMany: async (ids) => (await storeReady).removeMany(ids),
      clear: async () => (await storeReady).clear(),
      readMedia: async (id) => (await storeReady).readMedia(id),
      mediaPath: async (id) => (await storeReady).mediaPath(id),
    },
    catalog,
    registry,
    resolveSecrets,
    imageTimeoutMs: config.imageTimeoutMs,
    videoTimeoutMs: config.videoTimeoutMs,
    pollIntervalMs: config.pollIntervalMs,
    maxMediaBytes: LIMITS.maxMediaBytes,
    retryAttempts: config.retryAttempts,
    retryBaseDelayMs: config.retryBaseDelayMs,
    retryMaxDelayMs: config.retryMaxDelayMs,
    providerSettings,
    modelSettings: createModelSettings(ctx, entry, () => catalog().models, () => catalog().custom),
    log: (event, fields) => ctx.logger?.debug?.(`media-studio: ${event}`, fields),
  })

  void runtime.isConfigured().then((ready) => {
    if (!ready) ctx.logger?.info?.('media-studio: no provider API key configured yet; the panel will show how to set one.')
  })

  ctx.effect(() => connection.fetch.register(createExecuteRoute(runtime)), 'skillre-agnes-studio client route')
  ctx.effect(() => connection.fetch.register(createMediaRoute(runtime)), 'skillre-agnes-studio media route')
  ctx.effect(() => () => runtime.dispose(), 'skillre-agnes-studio background jobs')

  // This plugin ships its own Settings page, so the schema-derived auto page is
  // suppressed for this row.
  ctx.inject(['settings'], (settingsCtx: Context) => {
    settingsCtx.effect(
      () =>
        service<{ configure(input: { auto: boolean }, owner?: unknown): Disposer }>(settingsCtx, 'settings')?.configure({ auto: false }, ctx.fiber) ??
        (() => undefined),
      'skillre-agnes-studio settings page policy',
    )
  })

  if (config.enableTools) {
    let disposeTools: Disposer = () => undefined
    const syncTools = (): void => {
      disposeTools()
      disposeTools = () => undefined
      try {
        disposeTools = registerAgentTools(
          ctx,
          runtime,
          () => service<Attachments>(ctx, 'attachments'),
          () => catalog().models,
          { legacyAliases: true, providerTools: true },
        )
      } catch (error) {
        ctx.logger?.error?.(`media-studio: failed to register the model tools: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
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
    ctx.effect(
      () =>
        ctx.on('loader/volatile-update', (paths: readonly (readonly string[])[]) => {
          const touched = new Set(['models', 'providers', 'defaultImageModel', 'defaultVideoModel'])
          if (!paths.some((path) => touched.has(String(path[0])))) return
          syncTools()
        }),
      'skillre-agnes-studio model tool reload',
    )
  }

  // The onboarding manual for provider configuration, registered as a runtime
  // skill so an Agent already knows the flow before the user explains it.
  ctx.inject(['skills'], (skillsCtx: Context) => {
    skillsCtx.effect(
      () => registerProviderSkill(skillsCtx) ?? (() => undefined),
      'skillre-agnes-studio provider skill',
    )
  })
}

/** Re-export the live provider catalog type for tests. */
export type { Catalog }
