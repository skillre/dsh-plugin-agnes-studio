/**
 * The provider settings port: one Host-side read/write path shared by the DSH
 * Settings page and the agent tools.
 *
 * Both surfaces must agree about validation, persistence and secret handling, so
 * neither re-implements the other. Configuration goes through the DSH settings
 * service (or the config editor fallback); secrets go through the DSH credentials
 * service and never enter the configuration document.
 */

import { StudioError } from './errors.js'
import {
  DEFAULT_PROVIDER_ID,
  MAX_PROVIDERS,
  MAX_TOTAL_MODELS,
  deriveDefaults,
  type ProviderConfig,
  type ProviderKeyStatus,
  type ProviderKeyStatuses,
  type ProviderTestCheck,
  type ProviderTestResult,
  type ProviderView,
  type ProvidersConfig,
} from './types.js'
import {
  assertProviderValid,
  derivedEnvName,
  driverInfos,
  normalizeEnvName,
  normalizeProviderConfig,
  resolveProvider,
  synthesizeLegacyProvider,
  validateProviderConfig,
  type LegacyProviderFields,
} from './providers/catalog.js'
import { assertEndpoint, downloadArtifact } from './providers/http.js'
import type { DriverEnv, DriverRegistry, DriverSecrets, FetchLike, MediaDriver, ResolvedProvider } from './providers/types.js'

/** How the port reaches DSH settings; built in `index.ts` around live services. */
export interface ProviderSettingsStore {
  readonly writable: boolean
  /** Human reason writes are impossible, when they are. */
  readonly writeError?: string
  /** Merge one volatile patch into this plugin's row. Throws on failure. */
  update(patch: Record<string, unknown>): Promise<void>
}

/** Everything the port needs, injected so tests stay offline. */
export interface ProviderSettingsDeps {
  readonly registry: DriverRegistry
  readonly store: ProviderSettingsStore
  /** The LIVE stored provider list. */
  readonly readProviders: () => readonly ProviderConfig[]
  /** The LIVE explicit default model keys. */
  readonly readDefaults: () => { readonly image: string; readonly video: string }
  /** The legacy single-vendor fields, for the synthesized built-in provider. */
  readonly readLegacy: () => LegacyProviderFields
  /** Describe one credential reference without exposing its value. */
  readonly keyInfo: (ref: string) => Promise<ProviderKeyStatus>
  /** Write (or clear with `null`) one credential reference. */
  readonly setKey: (ref: string, value: string | null) => Promise<void>
  /** Resolve the secrets for one provider operation; throws when unconfigured. */
  readonly resolveSecrets: (provider: ResolvedProvider) => Promise<DriverSecrets>
  readonly fetchImpl?: FetchLike
  readonly sleep?: (ms: number, signal?: AbortSignal) => Promise<void>
  readonly now?: () => Date
}

/** The provider surface the transport and tools use. */
export interface ProviderSettingsPort {
  read(): Promise<ProvidersConfig>
  save(providers: readonly ProviderConfig[], defaults?: { image?: string; video?: string }): Promise<ProvidersConfig>
  remove(id: string): Promise<ProvidersConfig>
  setKey(id: string, role: 'apiKey' | 'secretKey', value: string | null): Promise<ProvidersConfig>
  test(id: string, options?: { live?: boolean; signal?: AbortSignal }): Promise<ProviderTestResult>
}

/** The status reported when no credentials service or reference exists. */
const MISSING_KEY: ProviderKeyStatus = { configured: false, writable: true }

/** Default sleep that honours cancellation. */
function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted === true) {
      reject(new StudioError('cancelled', '请求已取消。'))
      return
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = (): void => {
      clearTimeout(timer)
      reject(new StudioError('cancelled', '请求已取消。'))
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

/** The credential reference one role uses for one stored config. */
export function envNameFor(config: ProviderConfig, role: 'apiKey' | 'secretKey'): string {
  const explicit = role === 'apiKey' ? config.apiKeyEnv : config.secretKeyEnv
  return normalizeEnvName(explicit) ?? (role === 'apiKey' ? derivedEnvName(config.id) : '')
}

/** Build the provider settings port. */
export function createProviderSettings(deps: ProviderSettingsDeps): ProviderSettingsPort {
  const now = deps.now ?? (() => new Date())
  const sleep = deps.sleep ?? defaultSleep
  const fetchImpl: FetchLike = deps.fetchImpl ?? ((input, init) => fetch(input, init))
  /** Last explicit connection-test result per provider, for the Settings page. */
  const tested = new Map<string, { ok: boolean; checkedAt: string; message: string }>()

  /** The configurations the page should display. */
  const displayConfigs = (): { configs: ProviderConfig[]; builtinProvider?: ProviderConfig; custom: boolean } => {
    const stored = deps.readProviders().map(normalizeProviderConfig)
    if (stored.length > 0) return { configs: stored, custom: true }
    const builtin = synthesizeLegacyProvider(deps.readLegacy())
    return { configs: [builtin], builtinProvider: builtin, custom: false }
  }

  const keyStatus = async (config: ProviderConfig, role: 'apiKey' | 'secretKey'): Promise<ProviderKeyStatus> => {
    const env = envNameFor(config, role)
    if (env === '') return MISSING_KEY
    try {
      return await deps.keyInfo(env)
    } catch {
      return MISSING_KEY
    }
  }

  const keysFor = async (config: ProviderConfig, driver: MediaDriver | undefined): Promise<ProviderKeyStatuses> => {
    const apiKey = await keyStatus(config, 'apiKey')
    const secretKey = driver?.auth.secretRoles.includes('secretKey') === true ? await keyStatus(config, 'secretKey') : undefined
    return { apiKey, ...(secretKey === undefined ? {} : { secretKey }) }
  }

  const viewOf = async (config: ProviderConfig, driver: MediaDriver | undefined): Promise<ProviderView> => {
    const resolved = driver === undefined ? undefined : resolveProvider(config, driver)
    const status = tested.get(config.id)
    return {
      config,
      models: resolved?.models ?? [],
      keys: await keysFor(config, driver),
      ...(status === undefined ? {} : { status }),
    }
  }

  /** Build the whole answer from a list plus defaults, without re-reading DSH. */
  const answer = async (
    configs: readonly ProviderConfig[],
    defaults: { readonly image: string; readonly video: string },
    builtinProvider: ProviderConfig | undefined,
    custom: boolean,
  ): Promise<ProvidersConfig> => {
    const views: ProviderView[] = []
    for (const config of configs) views.push(await viewOf(config, deps.registry.get(config.driver)))
    const live = deriveDefaults(
      views.flatMap((view) => view.models),
      views.map((view) => ({ id: view.config.id, enabled: view.config.enabled })),
      defaults,
    )
    return {
      providers: views,
      defaults: live,
      drivers: driverInfos(deps.registry),
      ...(builtinProvider === undefined ? {} : { builtinProvider }),
      custom,
      writable: deps.store.writable,
      ...(deps.store.writeError === undefined ? {} : { writeError: deps.store.writeError }),
    }
  }

  /** Validate and persist one provider list plus defaults. */
  const save = async (
    providers: readonly ProviderConfig[],
    defaults: { image?: string; video?: string } = {},
  ): Promise<ProvidersConfig> => {
    if (!deps.store.writable) throw new StudioError('storage-failed', deps.store.writeError ?? '当前 profile 不可写，无法保存供应商配置。')
    if (providers.length > MAX_PROVIDERS) throw new StudioError('invalid-parameter', `最多配置 ${MAX_PROVIDERS} 个供应商。`)
    const normalized: ProviderConfig[] = []
    const ids: string[] = []
    for (const input of providers) {
      const config = normalizeProviderConfig(input)
      const driver = deps.registry.get(config.driver)
      assertProviderValid(validateProviderConfig(config, driver, ids))
      if (!ids.includes(config.id)) ids.push(config.id)
      normalized.push(config)
    }
    const total = normalized.reduce((sum, config) => sum + config.models.length, 0)
    if (total > MAX_TOTAL_MODELS) throw new StudioError('invalid-parameter', `模型总数不能超过 ${MAX_TOTAL_MODELS} 个。`)
    const nextDefaults = {
      image: defaults.image ?? deps.readDefaults().image,
      video: defaults.video ?? deps.readDefaults().video,
    }
    // One update keeps the trio atomic: provider list + the defaults that point
    // into it must never be observed half-applied.
    await deps.store.update({
      providers: normalized,
      defaultImageModel: nextDefaults.image,
      defaultVideoModel: nextDefaults.video,
    })
    return answer(normalized, nextDefaults, undefined, normalized.length > 0)
  }

  /** Build the minimal driver environment used by a live probe. */
  const probeEnv = (
    provider: ResolvedProvider,
    secrets: DriverSecrets,
    signal: AbortSignal | undefined,
  ): DriverEnv => ({
    provider,
    secrets,
    fetchImpl,
    sleep,
    imageTimeoutMs: 60_000,
    videoTimeoutMs: provider.timeoutMs,
    pollIntervalMs: 2_000,
    maxMediaBytes: 8 * 1024 * 1024,
    ...(signal === undefined ? {} : { signal }),
    log: () => undefined,
    download: (url, options) => downloadArtifact({ ...probeEnv(provider, secrets, signal) }, url, options ?? {}),
    extra: {},
  })

  const port: ProviderSettingsPort = {
    async read() {
      const { configs, builtinProvider } = displayConfigs()
      return answer(configs, deps.readDefaults(), builtinProvider, builtinProvider === undefined)
    },

    save,

    async remove(id) {
      const stored = deps.readProviders().map(normalizeProviderConfig)
      const next = stored.filter((config) => config.id !== id)
      if (next.length === stored.length) throw new StudioError('bad-request', `找不到供应商 ${id}。`)
      return save(next)
    },

    async setKey(id, role, value) {
      if (!deps.store.writable) throw new StudioError('storage-failed', deps.store.writeError ?? '当前 profile 不可写，无法保存密钥。')
      const { configs } = displayConfigs()
      const config = configs.find((entry) => entry.id === id)
      if (config === undefined) throw new StudioError('bad-request', `找不到供应商 ${id}。`)
      const driver = deps.registry.get(config.driver)
      if (role === 'secretKey' && (driver?.auth.secretRoles.includes('secretKey') ?? false) === false) {
        throw new StudioError('bad-request', '这个驱动不需要 Secret Key。')
      }
      const ref = envNameFor(config, role)
      if (ref === '') throw new StudioError('invalid-parameter', '请先为这个供应商填写凭据引用名。')
      const trimmed = value === null ? null : value.trim()
      if (trimmed !== null && trimmed === '') throw new StudioError('invalid-parameter', '密钥不能为空；要清除请使用清除操作。')
      await deps.setKey(ref, trimmed)
      return answer(configs, deps.readDefaults(), undefined, deps.readProviders().length > 0)
    },

    async test(id, options = {}) {
      const { configs } = displayConfigs()
      const config = configs.find((entry) => entry.id === id)
      if (config === undefined) throw new StudioError('bad-request', `找不到供应商 ${id}。`)
      const driver = deps.registry.get(config.driver)
      if (driver === undefined) return { ok: false, checks: [{ name: 'driver', ok: false, detail: `未知驱动 ${config.driver}` }] }
      const checks: ProviderTestCheck[] = []
      const issues = validateProviderConfig(config, driver, [])
      checks.push({
        name: '配置',
        ok: issues.length === 0,
        ...(issues.length === 0 ? {} : { detail: issues.map((issue) => `${issue.path}: ${issue.message}`).join('；') }),
      })
      const baseUrl = config.baseUrl !== '' ? config.baseUrl : driver.defaultBaseUrl
      try {
        assertEndpoint(baseUrl, config.allowPrivate)
        checks.push({ name: '地址', ok: true, detail: baseUrl })
      } catch (error) {
        checks.push({ name: '地址', ok: false, detail: error instanceof Error ? error.message : String(error) })
      }
      const provider = resolveProvider(config, driver)
      let secrets: DriverSecrets | undefined
      try {
        secrets = await deps.resolveSecrets(provider)
        checks.push({ name: '密钥', ok: true })
      } catch (error) {
        checks.push({ name: '密钥', ok: false, detail: error instanceof Error ? error.message : String(error) })
      }
      if (options.live === true && secrets !== undefined && checks.every((check) => check.ok)) {
        const env = probeEnv(provider, secrets, options.signal)
        const client = driver.createClient(env)
        try {
          if (typeof client.probe === 'function') {
            const probe = await client.probe({ signal: options.signal })
            checks.push({ name: '在线探测', ok: probe.ok, detail: probe.message })
          } else if (typeof client.listModels === 'function') {
            const probe = await client.listModels({ signal: options.signal })
            checks.push({
              name: '在线探测',
              ok: probe.error === undefined,
              ...(probe.error === undefined ? { detail: `上游返回 ${probe.models.length} 个模型` } : { detail: probe.error }),
            })
          } else {
            checks.push({ name: '在线探测', ok: true, detail: '这个驱动没有公开的探测端点，配置与密钥校验通过。' })
          }
        } catch (error) {
          checks.push({ name: '在线探测', ok: false, detail: error instanceof Error ? error.message : String(error) })
        }
      }
      const ok = checks.every((check) => check.ok)
      tested.set(id, {
        ok,
        checkedAt: now().toISOString(),
        message: checks.find((check) => !check.ok)?.detail ?? '连接正常',
      })
      return { ok, checks }
    },
  }

  return port
}

/** The stored id used when only the legacy fields exist. */
export const BUILTIN_PROVIDER_ID = DEFAULT_PROVIDER_ID
