/**
 * Offline tests for the provider settings port: the one write path shared by the
 * Settings page and the agent tools.
 */

import { describe, expect, it } from 'vitest'
import { createProviderSettings } from '../src/providerSettings.js'
import { BUILTIN_MODELS, type ProviderConfig } from '../src/types.js'
import type { DriverRegistry, MediaDriver } from '../src/providers/types.js'
import { StudioError } from '../src/errors.js'

const MODELS = BUILTIN_MODELS.map((model) => ({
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

const DRIVER: MediaDriver = {
  id: 'agnes',
  label: 'Agnes AI',
  kinds: ['image', 'video'],
  auth: { defaultKind: 'bearer', supported: ['bearer'], secretRoles: ['apiKey'] },
  defaultBaseUrl: 'https://apihub.agnes-ai.com/v1',
  defaultTimeoutMs: 900_000,
  defaultModels: MODELS,
  createClient: (env) => ({
    generateImage: async () => ({ bytes: new Uint8Array([1]), mediaType: 'image/png' }),
    generateVideo: async () => ({ bytes: new Uint8Array([2]), mediaType: 'video/mp4', upstreamId: 'v1' }),
    listModels: async () => ({ models: ['agnes-image-2.5-flash'] }),
    probe: async () => ({ ok: true, message: 'ok' }),
  }),
}

const REGISTRY: DriverRegistry = { get: (id) => (id === 'agnes' ? DRIVER : undefined), list: () => [DRIVER] }
const LEGACY = { baseUrl: 'https://apihub.agnes-ai.com/v1', credentialRef: 'AGNES_API_KEY', apiKeyEnv: 'AGNES_API_KEY', models: [] }

function harness(options: { writable?: boolean } = {}) {
  const state = {
    providers: [] as ProviderConfig[],
    defaults: { image: '', video: '' },
  }
  const keys = new Map<string, string>()
  const updates: Record<string, unknown>[] = []
  const port = createProviderSettings({
    registry: REGISTRY,
    store: {
      writable: options.writable !== false,
      update: async (patch) => {
        updates.push(patch)
        state.providers = (patch['providers'] as ProviderConfig[]) ?? []
        state.defaults = {
          image: String(patch['defaultImageModel'] ?? ''),
          video: String(patch['defaultVideoModel'] ?? ''),
        }
      },
    },
    readProviders: () => state.providers,
    readDefaults: () => state.defaults,
    readLegacy: () => LEGACY,
    keyInfo: async (ref) => (keys.has(ref) ? { configured: true, writable: true, source: 'credential' } : { configured: false, writable: true }),
    setKey: async (ref, value) => {
      if (value === null) keys.delete(ref)
      else keys.set(ref, value)
    },
    resolveSecrets: async (provider) => {
      const value = keys.get(provider.apiKeyEnv)
      if (value === undefined) throw new StudioError('key-missing', 'no key')
      return { apiKey: value }
    },
  })
  return { port, state, keys, updates }
}

const SAVED: ProviderConfig = {
  id: 'house',
  label: 'House',
  driver: 'agnes',
  baseUrl: '',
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
  models: [{ ...MODELS[0]!, id: 'house-image' }],
}

describe('provider settings port', () => {
  it('shows the synthesized built-in provider before anything is stored', async () => {
    const { port } = harness()
    const config = await port.read()
    expect(config.custom).toBe(false)
    expect(config.builtinProvider?.id).toBe('agnes')
    expect(config.providers).toHaveLength(1)
    expect(config.providers[0]?.keys.apiKey.configured).toBe(false)
    expect(config.drivers[0]?.id).toBe('agnes')
    expect(config.defaults.image).toBe('agnes/agnes-image-2.5-flash')
  })

  it('saves providers and derives the defaults from the new list', async () => {
    const { port, updates } = harness()
    const config = await port.save([SAVED])
    expect(updates).toHaveLength(1)
    expect(config.custom).toBe(true)
    expect(config.providers[0]?.config.id).toBe('house')
    expect(config.defaults.image).toBe('house/house-image')
    expect(config.providers[0]?.models[0]?.key).toBe('house/house-image')
  })

  it('refuses an invalid provider without writing', async () => {
    const { port, updates } = harness()
    await expect(port.save([{ ...SAVED, id: 'Bad Id' }])).rejects.toMatchObject({ code: 'invalid-parameter' })
    expect(updates).toHaveLength(0)
  })

  it('refuses writes on a read-only profile', async () => {
    const { port } = harness({ writable: false })
    await expect(port.save([SAVED])).rejects.toMatchObject({ code: 'storage-failed' })
    await expect(port.setKey('agnes', 'apiKey', 'sk-x')).rejects.toMatchObject({ code: 'storage-failed' })
  })

  it('writes and clears one key without exposing its value', async () => {
    const { port, keys } = harness()
    await port.save([SAVED])
    const withKey = await port.setKey('house', 'apiKey', 'sk-secret-value')
    expect(keys.get('HOUSE_KEY')).toBe('sk-secret-value')
    expect(withKey.providers[0]?.keys.apiKey.configured).toBe(true)
    expect(JSON.stringify(withKey)).not.toContain('sk-secret-value')
    const cleared = await port.setKey('house', 'apiKey', null)
    expect(cleared.providers[0]?.keys.apiKey.configured).toBe(false)
    expect(keys.has('HOUSE_KEY')).toBe(false)
  })

  it('refuses a second secret on a single-key driver', async () => {
    const { port } = harness()
    await port.save([SAVED])
    await expect(port.setKey('house', 'secretKey', 'x')).rejects.toMatchObject({ code: 'bad-request' })
  })

  it('removes one provider and keeps the rest', async () => {
    const { port } = harness()
    await port.save([SAVED])
    const saved = await port.save([SAVED, { ...SAVED, id: 'second', apiKeyEnv: 'SECOND_KEY' }])
    expect(saved.providers).toHaveLength(2)
    const removed = await port.remove('second')
    expect(removed.providers.map((view) => view.config.id)).toEqual(['house'])
    await expect(port.remove('missing')).rejects.toMatchObject({ code: 'bad-request' })
  })

  it('reports local checks and a live probe separately', async () => {
    const { port } = harness()
    await port.save([SAVED])
    const noKey = await port.test('house', { live: true })
    expect(noKey.ok).toBe(false)
    expect(noKey.checks.find((check) => check.name === '密钥')?.ok).toBe(false)

    await port.setKey('house', 'apiKey', 'sk-secret-value')
    const live = await port.test('house', { live: true })
    expect(live.ok).toBe(true)
    expect(live.checks.find((check) => check.name === '在线探测')?.ok).toBe(true)
    // A later read carries the last explicit test status for the page's badge.
    const config = await port.read()
    expect(config.providers[0]?.status?.ok).toBe(true)
  })
})
