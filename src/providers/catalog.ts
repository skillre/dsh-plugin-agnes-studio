/**
 * The provider catalog: stored configuration → resolved providers and the flat
 * model list the dashboard, tools and runtime share.
 *
 * Two input shapes are supported on purpose:
 * - the new `providers` array, when the user configured anything;
 * - the legacy single-vendor fields (`baseUrl`/`credentialRef`/`apiKeyEnv`/
 *   `models`), synthesized into one built-in `agnes` provider so an upgrade needs
 *   no migration step and an old patch row keeps working verbatim.
 *
 * Everything here is pure and tolerant: a malformed provider contributes what it
 * can instead of bricking the runtime. The Settings page validates loudly before
 * anything is written; a read path never throws.
 */

import { StudioError } from '../errors.js'
import {
  BUILTIN_MODELS,
  DEFAULT_PROVIDER_ID,
  MAX_MODELS_PER_PROVIDER,
  MAX_PROVIDERS,
  MAX_TOTAL_MODELS,
  PROVIDER_ID_PATTERN,
  isProviderAuthKind,
  modelKey,
  normalizeProviderModels,
  parseJsonObject,
  splitModelKey,
} from '../types.js'
import type {
  DriverAuthInfo,
  DriverInfo,
  MediaKind,
  ModelConfig,
  ModelSpec,
  ProviderConfig,
  ProviderModelConfig,
} from '../types.js'
import type { DriverRegistry, MediaDriver, ResolvedProvider } from './types.js'

/** The credential reference a provider gets when the user left it empty. */
export function derivedEnvName(providerId: string): string {
  const normalized = providerId
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
  return `AGNES_STUDIO_${normalized === '' ? 'PROVIDER' : normalized}_API_KEY`
}

/** Validate a credential reference name; return the trimmed value or undefined. */
export function normalizeEnvName(value: string): string | undefined {
  const trimmed = value.trim()
  if (trimmed === '') return undefined
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(trimmed)) return undefined
  return trimmed
}

/** Whether a value looks like a secret rather than a reference name. */
export function looksLikeSecret(value: string): boolean {
  const trimmed = value.trim()
  if (trimmed.length < 16) return false
  return /^(sk-|r8_|key-|ak-|[A-Za-z0-9+/=_-]{32,})$/.test(trimmed)
}

/** Convert a shipped/legacy model spec into the settings wire shape. */
export function toProviderModelConfig(model: ModelSpec | ModelConfig): ProviderModelConfig {
  return {
    id: model.id,
    kind: model.kind,
    label: model.label,
    note: model.note,
    sizes: [...model.sizes],
    ratios: [...model.ratios],
    modes: [...model.modes],
    seconds: [...model.seconds],
    maxImages: model.maxImages,
    supportsVideoReference: model.supportsVideoReference,
    supportsAudioReference: model.supportsAudioReference,
    extra: '',
  }
}

/** The built-in legacy catalog as provider models, used by the `agnes` driver. */
export function legacyProviderModels(): ProviderModelConfig[] {
  return BUILTIN_MODELS.map(toProviderModelConfig)
}

/** Advertise every registered driver to the Settings page and agent tools. */
export function driverInfos(registry: DriverRegistry): DriverInfo[] {
  return registry.list().map((driver) => ({
    id: driver.id,
    label: driver.label,
    kinds: [...driver.kinds],
    defaultBaseUrl: driver.defaultBaseUrl,
    defaultTimeoutMs: driver.defaultTimeoutMs,
    auth: {
      defaultKind: driver.auth.defaultKind,
      supported: [...driver.auth.supported],
      ...(driver.auth.defaultHeader === undefined ? {} : { defaultHeader: driver.auth.defaultHeader }),
      ...(driver.auth.defaultQueryParam === undefined ? {} : { defaultQueryParam: driver.auth.defaultQueryParam }),
      secretRoles: [...driver.auth.secretRoles],
    },
    defaultModels: driver.defaultModels.map((model) => ({ ...model })),
  }))
}

/** Normalize one stored/partial provider config without throwing. */
export function normalizeProviderConfig(input: Partial<ProviderConfig> | null | undefined): ProviderConfig {
  const record = (input ?? {}) as Partial<ProviderConfig>
  const id = typeof record.id === 'string' ? record.id.trim().toLowerCase() : ''
  const models: ProviderModelConfig[] = []
  if (Array.isArray(record.models)) {
    for (const entry of record.models.slice(0, MAX_MODELS_PER_PROVIDER)) {
      const model = normalizeProviderModelConfig(entry)
      if (model !== undefined) models.push(model)
    }
  }
  return {
    id,
    label: typeof record.label === 'string' ? record.label.trim() : '',
    driver: typeof record.driver === 'string' && record.driver.trim() !== '' ? record.driver.trim() : DEFAULT_PROVIDER_ID,
    baseUrl: typeof record.baseUrl === 'string' ? record.baseUrl.trim().replace(/\/+$/, '') : '',
    enabled: record.enabled !== false,
    apiKeyEnv: typeof record.apiKeyEnv === 'string' ? record.apiKeyEnv.trim() : '',
    secretKeyEnv: typeof record.secretKeyEnv === 'string' ? record.secretKeyEnv.trim() : '',
    authType: isProviderAuthKind(record.authType) ? record.authType : 'auto',
    headerName: typeof record.headerName === 'string' && record.headerName.trim() !== '' ? record.headerName.trim() : 'Authorization',
    headerPrefix: typeof record.headerPrefix === 'string' ? record.headerPrefix : '',
    queryParam: typeof record.queryParam === 'string' && record.queryParam.trim() !== '' ? record.queryParam.trim() : 'key',
    allowPrivate: record.allowPrivate === true,
    headers: typeof record.headers === 'string' ? record.headers.trim() : '',
    params: typeof record.params === 'string' ? record.params.trim() : '',
    timeoutMs: typeof record.timeoutMs === 'number' && Number.isFinite(record.timeoutMs) ? Math.max(0, Math.floor(record.timeoutMs)) : 0,
    models,
  }
}

/** Normalize one model entry, dropping entries without an id or kind. */
export function normalizeProviderModelConfig(entry: Partial<ProviderModelConfig> | null | undefined): ProviderModelConfig | undefined {
  if (entry === null || typeof entry !== 'object') return undefined
  const id = typeof entry.id === 'string' ? entry.id.trim() : ''
  if (id === '') return undefined
  const kind: MediaKind = entry.kind === 'video' ? 'video' : 'image'
  return {
    id,
    kind,
    label: typeof entry.label === 'string' ? entry.label.trim() : '',
    note: typeof entry.note === 'string' ? entry.note.trim() : '',
    sizes: Array.isArray(entry.sizes) ? entry.sizes.filter((value): value is string => typeof value === 'string' && value.trim() !== '').map((value) => value.trim()) : [],
    ratios: Array.isArray(entry.ratios) ? entry.ratios.filter((value): value is string => typeof value === 'string' && value.trim() !== '').map((value) => value.trim()) : [],
    modes: Array.isArray(entry.modes) ? entry.modes.filter((value): value is string => typeof value === 'string' && value.trim() !== '').map((value) => value.trim()) : [],
    seconds: Array.isArray(entry.seconds)
      ? [...new Set(entry.seconds.filter((value): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 60))].sort((a, b) => a - b)
      : [],
    maxImages: typeof entry.maxImages === 'number' && Number.isFinite(entry.maxImages) ? Math.min(12, Math.max(0, Math.floor(entry.maxImages))) : 8,
    supportsVideoReference: entry.supportsVideoReference === true,
    supportsAudioReference: entry.supportsAudioReference === true,
    extra: typeof entry.extra === 'string' ? entry.extra.trim() : '',
  }
}

/** One stored config with every driver default applied. */
export function resolveProvider(config: ProviderConfig, driver: MediaDriver): ResolvedProvider {
  const label = config.label !== '' ? config.label : driver.label
  const baseUrl = (config.baseUrl !== '' ? config.baseUrl : driver.defaultBaseUrl).replace(/\/+$/, '')
  const models = normalizeProviderModels(config.models, { id: config.id, label }, driver.defaultModels)
  return {
    id: config.id,
    label,
    driver: driver.id,
    baseUrl,
    enabled: config.enabled,
    apiKeyEnv: normalizeEnvName(config.apiKeyEnv) ?? derivedEnvName(config.id),
    secretKeyEnv: normalizeEnvName(config.secretKeyEnv) ?? '',
    authType: config.authType,
    headerName: config.headerName !== '' ? config.headerName : (driver.auth.defaultHeader ?? 'Authorization'),
    headerPrefix: config.headerPrefix,
    queryParam: config.queryParam !== '' ? config.queryParam : (driver.auth.defaultQueryParam ?? 'key'),
    allowPrivate: config.allowPrivate,
    headers: parseHeaders(config.headers),
    params: parseParams(config.params),
    timeoutMs: config.timeoutMs > 0 ? config.timeoutMs : driver.defaultTimeoutMs,
    models,
    raw: config,
  }
}

/** Parse static headers tolerantly; a bad value simply contributes none. */
export function parseHeaders(text: string): Record<string, string> {
  const parsed = parseJsonObject(text)
  if (parsed.value === undefined) return {}
  const headers: Record<string, string> = {}
  for (const [name, value] of Object.entries(parsed.value)) {
    if (typeof value === 'string') headers[name] = value
  }
  return headers
}

/** Parse driver parameters tolerantly. */
export function parseParams(text: string): Record<string, unknown> {
  return parseJsonObject(text).value ?? {}
}

/** The legacy single-vendor fields, as the catalog sees them. */
export interface LegacyProviderFields {
  readonly baseUrl: string
  readonly credentialRef: string
  readonly apiKeyEnv: string
  readonly models: readonly ModelConfig[]
}

/** Synthesize the built-in provider from the legacy single-vendor fields. */
export function synthesizeLegacyProvider(legacy: LegacyProviderFields): ProviderConfig {
  return {
    id: DEFAULT_PROVIDER_ID,
    label: 'Agnes AI',
    driver: 'agnes',
    baseUrl: legacy.baseUrl,
    enabled: true,
    apiKeyEnv: normalizeEnvName(legacy.credentialRef) ?? (normalizeEnvName(legacy.apiKeyEnv) ?? 'AGNES_API_KEY'),
    secretKeyEnv: '',
    authType: 'auto',
    headerName: 'Authorization',
    headerPrefix: '',
    queryParam: 'key',
    allowPrivate: false,
    headers: '',
    params: '',
    timeoutMs: 0,
    models: legacy.models.map(toProviderModelConfig),
  }
}

/** Everything the runtime and the dashboard derive from configuration. */
export interface Catalog {
  /** Every configured provider, enabled or not; disabled ones still resolve. */
  readonly providers: readonly ResolvedProvider[]
  /** Enabled providers' models, flattened in configuration order. */
  readonly models: readonly ModelSpec[]
  readonly defaults: { readonly image: string; readonly video: string }
  readonly custom: boolean
  readonly builtinProvider?: ProviderConfig
}

/** Input accepted by {@link resolveCatalog}. */
export interface CatalogInput {
  readonly providers: readonly ProviderConfig[]
  readonly defaultImageModel: string
  readonly defaultVideoModel: string
  readonly legacy: LegacyProviderFields
  readonly registry: DriverRegistry
}

/**
 * Resolve the stored configuration into the runtime catalog.
 *
 * Unknown drivers are skipped from the runtime catalog (the Settings page still
 * shows the stored row, so the user can fix or delete it) and never throw here.
 */
export function resolveCatalog(input: CatalogInput): Catalog {
  let stored: ProviderConfig[] = input.providers.slice(0, MAX_PROVIDERS).map(normalizeProviderConfig)
  let builtinProvider: ProviderConfig | undefined
  if (stored.length === 0) {
    builtinProvider = synthesizeLegacyProvider(input.legacy)
    stored = [builtinProvider]
  }

  const seen = new Set<string>()
  const providers: ResolvedProvider[] = []
  for (const config of stored) {
    if (config.id === '' || seen.has(config.id)) continue
    seen.add(config.id)
    const driver = input.registry.get(config.driver)
    if (driver === undefined) continue
    providers.push(resolveProvider(config, driver))
  }

  const models: ModelSpec[] = []
  for (const provider of providers) {
    if (!provider.enabled) continue
    for (const model of provider.models) {
      if (models.length >= MAX_TOTAL_MODELS) break
      models.push(model)
    }
  }

  const custom = input.providers.length > 0 || input.legacy.models.length > 0
  return {
    providers,
    models,
    defaults: {
      image: pickDefault(models, providers, input.defaultImageModel, 'image'),
      video: pickDefault(models, providers, input.defaultVideoModel, 'video'),
    },
    custom,
    ...(builtinProvider === undefined ? {} : { builtinProvider }),
  }
}

/** Validate one explicit default key against the live catalog, else fall back. */
function pickDefault(models: readonly ModelSpec[], providers: readonly ResolvedProvider[], preferred: string, kind: MediaKind): string {
  const enabled = new Set(providers.filter((provider) => provider.enabled).map((provider) => provider.id))
  const preferredSplit = preferred === '' ? undefined : splitModelKey(preferred)
  if (preferredSplit !== undefined && enabled.has(preferredSplit.provider)) {
    const hit = models.find((model) => model.key === preferred && model.kind === kind)
    if (hit?.key !== undefined) return hit.key
  }
  const first = models.find((model) => model.kind === kind && model.key !== undefined)
  return first?.key ?? ''
}

/** The enabled provider that owns one model key, if any. */
export function providerOf(models: readonly ModelSpec[], key: string): ModelSpec | undefined {
  return models.find((model) => model.key === key)
}

/** The model key for a provider-scoped model id. */
export function keyFor(providerId: string, modelId: string): string {
  return modelKey(providerId, modelId)
}

/**
 * Validate one provider as the Settings page / agent tools submitted it.
 *
 * Returns every issue with a path so the caller can point at a field; an empty
 * list means the row is safe to persist. This is stricter than the tolerant read
 * path on purpose: a read never throws, a write must refuse bad input loudly.
 */
export interface ProviderIssue {
  readonly path: string
  readonly message: string
}

/** Known driver metadata used while validating one submitted provider. */
export function validateProviderConfig(
  config: ProviderConfig,
  driver: MediaDriver | undefined,
  existingIds: readonly string[] = [],
): ProviderIssue[] {
  const issues: ProviderIssue[] = []
  if (!PROVIDER_ID_PATTERN.test(config.id)) issues.push({ path: 'id', message: 'id 必须是 2–32 位小写字母/数字/连字符，且以字母开头。' })
  if (existingIds.includes(config.id)) issues.push({ path: 'id', message: `供应商 id 重复：${config.id}` })
  if (driver === undefined) issues.push({ path: 'driver', message: `未知驱动：${config.driver}` })
  else if (driver.id !== config.driver) issues.push({ path: 'driver', message: `驱动不匹配：配置是 ${config.driver}，解析到 ${driver.id}。` })
  if (config.baseUrl !== '') {
    try {
      // eslint-disable-next-line no-new
      new URL(config.baseUrl)
    } catch {
      issues.push({ path: 'baseUrl', message: 'baseUrl 不是合法 URL。' })
    }
  }
  if (driver !== undefined && !driver.auth.supported.includes(config.authType) && config.authType !== 'auto') {
    issues.push({ path: 'authType', message: `${driver.label} 不支持 ${config.authType} 认证。` })
  }
  if (driver !== undefined && config.authType === 'jwt-hmac' && driver.auth.secretRoles.includes('secretKey') === false) {
    issues.push({ path: 'secretKeyEnv', message: `${driver.label} 不需要 Secret Key。` })
  }
  if (config.apiKeyEnv !== '' && normalizeEnvName(config.apiKeyEnv) === undefined) {
    issues.push({ path: 'apiKeyEnv', message: '凭据引用名必须是环境变量形状（字母/数字/下划线，且不以数字开头）。' })
  }
  if (config.secretKeyEnv !== '' && normalizeEnvName(config.secretKeyEnv) === undefined) {
    issues.push({ path: 'secretKeyEnv', message: 'Secret Key 引用名必须是环境变量形状。' })
  }
  for (const [field, text] of [['headers', config.headers], ['params', config.params]] as const) {
    const parsed = parseJsonObject(text)
    if (parsed.error !== undefined) issues.push({ path: field, message: `${field} ${parsed.error}` })
  }
  if (config.models.length > MAX_MODELS_PER_PROVIDER) issues.push({ path: 'models', message: `每个供应商最多 ${MAX_MODELS_PER_PROVIDER} 个模型。` })
  const seenModels = new Set<string>()
  for (const model of config.models) {
    if (model.id.trim() === '') issues.push({ path: 'models', message: '模型 id 不能为空。' })
    else {
      const identity = `${model.kind}:${model.id}`
      if (seenModels.has(identity)) issues.push({ path: 'models', message: `模型 id 重复：${model.id}` })
      else seenModels.add(identity)
    }
    if (driver !== undefined && !driver.kinds.includes(model.kind)) {
      issues.push({ path: 'models', message: `${driver.label} 不支持 ${model.kind} 模型（${model.id}）。` })
    }
    if (model.extra !== '') {
      const parsed = parseJsonObject(model.extra)
      if (parsed.error !== undefined) issues.push({ path: 'models', message: `${model.id} 的 extra ${parsed.error}` })
    }
  }
  return issues
}

/** Throw one readable error for a validation issue list. */
export function assertProviderValid(issues: readonly ProviderIssue[]): void {
  if (issues.length === 0) return
  const head = issues.slice(0, 4).map((issue) => `${issue.path}: ${issue.message}`).join('；')
  throw new StudioError('invalid-parameter', `供应商配置不合法：${head}`, { issues: issues.slice(0, 8) })
}

/** The auth info a provider column uses, for the Settings UI. */
export function authInfoOf(driver: MediaDriver): DriverAuthInfo {
  return driver.auth
}
