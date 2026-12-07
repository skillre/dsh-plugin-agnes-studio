/**
 * Offline tests for provider configuration, catalog resolution and the security
 * helpers the drivers share.
 */

import { describe, expect, it } from 'vitest'
import {
  BUILTIN_MODELS,
  deriveDefaults,
  emptyProviderConfig,
  normalizeProviderModels,
  type DriverInfo,
  type ModelSpec,
  type ProviderConfig,
} from '../src/types.js'
import {
  derivedEnvName,
  driverInfos,
  normalizeProviderConfig,
  resolveCatalog,
  resolveProvider,
  synthesizeLegacyProvider,
  validateProviderConfig,
} from '../src/providers/catalog.js'
import { assertEndpoint, redactSecrets, upstreamFailure } from '../src/providers/http.js'
import type { DriverRegistry, MediaDriver } from '../src/providers/types.js'

function providerModels() {
  return BUILTIN_MODELS.map((model) => ({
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
  }))
}

const DRIVER: MediaDriver = {
  id: 'agnes',
  label: 'Agnes AI',
  kinds: ['image', 'video'],
  auth: { defaultKind: 'bearer', supported: ['bearer', 'header'], secretRoles: ['apiKey'] },
  defaultBaseUrl: 'https://apihub.agnes-ai.com/v1',
  defaultTimeoutMs: 900_000,
  defaultModels: providerModels(),
  createClient: () => {
    throw new Error('not used')
  },
}

const REGISTRY: DriverRegistry = { get: (id) => (id === 'agnes' ? DRIVER : undefined), list: () => [DRIVER] }

const STORED: ProviderConfig = {
  id: 'agnes',
  label: 'House Agnes',
  driver: 'agnes',
  baseUrl: 'https://example.test/v1',
  enabled: true,
  apiKeyEnv: 'HOUSE_KEY',
  secretKeyEnv: '',
  authType: 'auto',
  headerName: 'Authorization',
  headerPrefix: '',
  queryParam: 'key',
  allowPrivate: false,
  headers: '',
  params: '',
  timeoutMs: 0,
  models: [],
}

const LEGACY = { baseUrl: 'https://apihub.agnes-ai.com/v1', credentialRef: 'AGNES_API_KEY', apiKeyEnv: 'AGNES_API_KEY', models: [] }

describe('provider config normalization', () => {
  it('fills every default without inventing an id', () => {
    const config = normalizeProviderConfig({ id: ' Ark ', driver: 'ark' })
    expect(config).toMatchObject({ id: 'ark', driver: 'ark', enabled: true, authType: 'auto', timeoutMs: 0, baseUrl: '' })
  })

  it('drops malformed model entries instead of failing the read path', () => {
    const config = normalizeProviderConfig({
      id: 'p',
      models: [
        { id: 'good', kind: 'image' },
        { id: '', kind: 'image' },
        { kind: 'video' },
      ] as never,
    })
    expect(config.models.map((model) => model.id)).toEqual(['good'])
  })

  it('derives a stable credential reference from the provider id', () => {
    expect(derivedEnvName('my-ark')).toBe('AGNES_STUDIO_MY_ARK_API_KEY')
    expect(normalizeProviderConfig({ id: 'ark' }).apiKeyEnv).toBe('')
  })

  it('builds the driver catalog the Settings wizard renders', () => {
    const infos: DriverInfo[] = driverInfos(REGISTRY)
    expect(infos).toHaveLength(1)
    expect(infos[0]).toMatchObject({ id: 'agnes', defaultBaseUrl: DRIVER.defaultBaseUrl })
    expect(infos[0]?.defaultModels).toHaveLength(BUILTIN_MODELS.length)
  })
})

describe('catalog resolution', () => {
  it('synthesizes the legacy single-vendor config into one built-in provider', () => {
    const catalog = resolveCatalog({ providers: [], defaultImageModel: '', defaultVideoModel: '', legacy: LEGACY, registry: REGISTRY })
    expect(catalog.custom).toBe(false)
    expect(catalog.builtinProvider?.id).toBe('agnes')
    expect(catalog.providers).toHaveLength(1)
    expect(catalog.models).toHaveLength(BUILTIN_MODELS.length)
    expect(catalog.defaults.image).toBe('agnes/agnes-image-2.5-flash')
    expect(catalog.defaults.video).toBe('agnes/agnes-video-2.5')
    // Every model carries its provider and qualified key for the picker.
    expect(catalog.models[0]).toMatchObject({ providerId: 'agnes', key: 'agnes/agnes-image-2.5-flash' })
  })

  it('prefers stored providers over the legacy fields', () => {
    const catalog = resolveCatalog({
      providers: [STORED],
      defaultImageModel: 'agnes/agnes-image-2.1-flash',
      defaultVideoModel: '',
      legacy: { ...LEGACY, models: [{ id: 'legacy-only', kind: 'image', label: '', note: '', sizes: [], ratios: [], modes: [], seconds: [], maxImages: 8, supportsVideoReference: false, supportsAudioReference: false }] },
      registry: REGISTRY,
    })
    expect(catalog.custom).toBe(true)
    expect(catalog.providers[0]?.label).toBe('House Agnes')
    expect(catalog.providers[0]?.baseUrl).toBe('https://example.test/v1')
    expect(catalog.models.map((model) => model.id)).not.toContain('legacy-only')
    expect(catalog.defaults.image).toBe('agnes/agnes-image-2.1-flash')
  })

  it('excludes a disabled provider from the model catalog but keeps it addressable', () => {
    const disabled = { ...STORED, enabled: false }
    const catalog = resolveCatalog({ providers: [disabled], defaultImageModel: '', defaultVideoModel: '', legacy: LEGACY, registry: REGISTRY })
    expect(catalog.providers).toHaveLength(1)
    expect(catalog.models).toEqual([])
    expect(catalog.defaults.image).toBe('')
  })

  it('resolves driver defaults into a provider when the stored list is empty', () => {
    const driver: MediaDriver = {
      ...DRIVER,
      id: 'ark',
      label: '火山方舟',
      defaultBaseUrl: 'https://ark.test/api/v3',
      defaultModels: [{ ...providerModels()[0]!, id: 'seedream' }],
    }
    const registry: DriverRegistry = { get: (id) => (id === 'ark' ? driver : undefined), list: () => [driver] }
    const resolved = resolveProvider({ ...STORED, id: 'ark', driver: 'ark', label: '', baseUrl: '', apiKeyEnv: '' }, driver)
    expect(resolved).toMatchObject({ label: '火山方舟', baseUrl: 'https://ark.test/api/v3', apiKeyEnv: 'AGNES_STUDIO_ARK_API_KEY' })
    expect(resolved.models.map((model) => model.id)).toEqual(['seedream'])
    void registry
  })

  it('gives one upstream id used by two kinds distinct qualified keys', () => {
    const config = normalizeProviderConfig({
      id: 'kling',
      models: [
        { id: 'kling-v2-1', kind: 'image' },
        { id: 'kling-v2-1', kind: 'video', modes: ['text'], seconds: [5] },
      ] as never,
    })
    const models = normalizeProviderModels(config.models, { id: 'kling', label: '可灵' })
    expect(models).toHaveLength(2)
    expect(models.map((model) => model.key)).toEqual(['kling/kling-v2-1#image', 'kling/kling-v2-1#video'])
  })
})

describe('provider validation', () => {
  it('accepts a clean config', () => {
    expect(validateProviderConfig({ ...STORED, models: [] }, DRIVER, [])).toEqual([])
  })

  it('reports the field path for each problem', () => {
    const bad: ProviderConfig = {
      ...STORED,
      id: 'Bad Id',
      driver: 'nope',
      baseUrl: 'not a url',
      apiKeyEnv: '1BAD',
      headers: '{oops',
      models: [{ ...providerModels()[0]!, id: '' }],
    }
    const issues = validateProviderConfig(bad, DRIVER, [])
    const paths = issues.map((issue) => issue.path)
    expect(paths).toContain('id')
    expect(paths).toContain('driver')
    expect(paths).toContain('baseUrl')
    expect(paths).toContain('apiKeyEnv')
    expect(paths).toContain('headers')
    expect(paths).toContain('models')
  })

  it('rejects a kind the driver cannot produce', () => {
    const imageOnly: MediaDriver = { ...DRIVER, kinds: ['image'] }
    const config = normalizeProviderConfig({ id: 'p', models: [{ id: 'v', kind: 'video', modes: ['text'], seconds: [5] }] as never })
    expect(validateProviderConfig(config, imageOnly, []).some((issue) => issue.message.includes('不支持 video'))).toBe(true)
  })

  it('catches a duplicate provider id at the list level', () => {
    expect(validateProviderConfig(STORED, DRIVER, ['agnes']).some((issue) => issue.message.includes('重复'))).toBe(true)
  })
})

describe('defaults', () => {
  const models: ModelSpec[] = [
    { id: 'a', kind: 'image', label: 'A', note: '', sizes: ['1K'], ratios: ['1:1'], modes: [], seconds: [], maxImages: 1, supportsVideoReference: false, supportsAudioReference: false, providerId: 'p', key: 'p/a' },
    { id: 'b', kind: 'video', label: 'B', note: '', sizes: ['720P'], ratios: ['16:9'], modes: ['text'], seconds: [5], maxImages: 0, supportsVideoReference: false, supportsAudioReference: false, providerId: 'p', key: 'p/b' },
  ]

  it('falls back to the first enabled model of the kind', () => {
    expect(deriveDefaults(models, [{ id: 'p', enabled: true }], { image: 'x/y', video: '' })).toEqual({ image: 'p/a', video: 'p/b' })
  })

  it('heals a default that points at a disabled provider', () => {
    expect(deriveDefaults(models, [{ id: 'p', enabled: false }], { image: 'p/a', video: 'p/b' })).toEqual({ image: '', video: '' })
  })

  it('keeps an explicit valid default', () => {
    expect(deriveDefaults(models, [{ id: 'p', enabled: true }], { image: 'p/a', video: 'p/b' })).toEqual({ image: 'p/a', video: 'p/b' })
  })

  it('builds an empty provider config from a driver template', () => {
    const config = emptyProviderConfig(driverInfos(REGISTRY)[0]!, 'copy')
    expect(config).toMatchObject({ id: 'copy', driver: 'agnes', enabled: true })
    expect(config.models.length).toBe(BUILTIN_MODELS.length)
  })
})

describe('security helpers', () => {
  it('redacts known secrets and bearer-shaped tokens', () => {
    expect(redactSecrets('key sk-live-abcdefgh and Bearer abcdefghijkl', ['sk-live-abcdefgh'])).toBe('key [redacted] and Bearer [redacted]')
  })

  it('refuses plain http unless the provider opted in', () => {
    expect(() => assertEndpoint('http://127.0.0.1:8188', false)).toThrow()
    expect(() => assertEndpoint('http://127.0.0.1:8188', true)).not.toThrow()
    expect(() => assertEndpoint('https://api.example.com', false)).not.toThrow()
    expect(() => assertEndpoint('https://user:pass@api.example.com', false)).toThrow()
  })

  it('maps upstream statuses onto stable codes', () => {
    expect(upstreamFailure(401, '{"error":{"message":"bad key"}}', 'X')).toMatchObject({ code: 'unauthorized' })
    expect(upstreamFailure(429, '', 'X')).toMatchObject({ code: 'rate-limited', retryable: true })
    expect(upstreamFailure(402, '', 'X')).toMatchObject({ code: 'quota-exceeded' })
    expect(upstreamFailure(400, '', 'X')).toMatchObject({ code: 'invalid-parameter' })
    expect(upstreamFailure(502, '', 'X')).toMatchObject({ code: 'upstream-failed', retryable: true })
  })

  it('never echoes a secret from an upstream error body', () => {
    const failure = upstreamFailure(400, '{"error":{"message":"bad key sk-secret-value-12345"}}', 'X', ['sk-secret-value-12345'])
    expect(failure.message).not.toContain('sk-secret-value-12345')
  })
})
