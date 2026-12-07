/**
 * Offline tests for the agent-facing tools: the generation tools resolve
 * provider-qualified models, and the provider tools configure a studio without
 * ever returning or accepting a leaked secret.
 */

import { describe, expect, it } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import { registerAgentTools } from '../src/tools.js'
import { BUILTIN_MODELS, modelKey, type ModelSpec, type ProviderConfig, type ProvidersConfig, type StudioState } from '../src/types.js'
import type { StudioRuntime } from '../src/runtime.js'

interface Registered {
  name: string
  parameters: Record<string, unknown>
  execute: (args: unknown, execution: { signal: AbortSignal }) => Promise<unknown>
}

function systemModels(): ModelSpec[] {
  return BUILTIN_MODELS.map((model) => ({ ...model, providerId: 'agnes', providerLabel: 'Agnes AI', key: `agnes/${model.id}` }))
}

const PROVIDER: ProviderConfig = {
  id: 'agnes',
  label: 'Agnes AI',
  driver: 'agnes',
  baseUrl: '',
  enabled: true,
  apiKeyEnv: 'AGNES_API_KEY',
  secretKeyEnv: '',
  authType: 'auto',
  headerName: 'Authorization',
  headerPrefix: '',
  queryParam: 'key',
  allowPrivate: false,
  headers: '',
  params: '',
  timeoutMs: 0,
  models: BUILTIN_MODELS.map((model) => ({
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
  })),
}

function providersConfig(): ProvidersConfig {
  return {
    providers: [
      {
        config: PROVIDER,
        models: systemModels(),
        keys: { apiKey: { configured: false, writable: true } },
      },
    ],
    defaults: { image: 'agnes/agnes-image-2.5-flash', video: 'agnes/agnes-video-2.5' },
    drivers: [
      {
        id: 'agnes',
        label: 'Agnes AI',
        kinds: ['image', 'video'],
        defaultBaseUrl: 'https://apihub.agnes-ai.com/v1',
        defaultTimeoutMs: 900_000,
        auth: { defaultKind: 'bearer', supported: ['bearer'], secretRoles: ['apiKey'] },
        defaultModels: PROVIDER.models,
      },
    ],
    custom: false,
    writable: true,
  }
}

function fakeRuntime(): {
  runtime: StudioRuntime
  generated: unknown[]
  savedProviders: unknown[]
  keys: { id: string; role: string; value: string | null }[]
} {
  const generated: unknown[] = []
  const savedProviders: unknown[] = []
  const keys: { id: string; role: string; value: string | null }[] = []
  const state: StudioState = {
    configured: true,
    keySource: 'credential',
    baseUrl: 'https://apihub.agnes-ai.com/v1',
    models: systemModels(),
    modelsCustom: false,
    upstreamModels: [],
    generations: [],
    running: [],
  }
  let providers = providersConfig()
  const runtime = {
    async state() {
      return state
    },
    models() {
      return systemModels()
    },
    defaults() {
      return providers.defaults
    },
    async generate(request: unknown) {
      generated.push(request)
      return {
        id: 'gen_1',
        kind: (request as { kind: string }).kind,
        status: 'succeeded',
        model: (request as { model: string }).model,
        provider: 'agnes',
        prompt: 'x',
        params: {},
        createdAt: new Date().toISOString(),
        asset: { src: '/m', mediaType: 'image/png', bytes: 1 },
      }
    },
    async readMedia() {
      return { bytes: new Uint8Array([1]), mediaType: 'image/png' }
    },
    async providersConfig() {
      return providers
    },
    async saveProviders(next: unknown) {
      savedProviders.push(next)
      const list = next as ProviderConfig[]
      providers = {
        ...providers,
        custom: true,
        providers: list.map((config) => ({
          config,
          models: config.models.map((model) => ({
            ...model,
            providerId: config.id,
            key: modelKey(config.id, model.id),
            extra: undefined,
          })) as unknown as ModelSpec[],
          keys: { apiKey: { configured: false, writable: true } },
        })),
      }
      return providers
    },
    async setProviderKey(id: string, role: string, value: string | null) {
      keys.push({ id, role, value })
      return {
        ...providers,
        providers: providers.providers.map((view) =>
          view.config.id === id ? { ...view, keys: { apiKey: { configured: value !== null, writable: true } } } : view,
        ),
      }
    },
    async removeProvider() {
      return providers
    },
    async testProvider() {
      return { ok: true, checks: [{ name: '配置', ok: true }] }
    },
  } as unknown as StudioRuntime
  return { runtime, generated, savedProviders, keys }
}

function register(runtime: StudioRuntime, options = {}): { tools: Map<string, Registered>; dispose: () => void } {
  const tools = new Map<string, Registered>()
  const ctx = {
    get: (key: string) =>
      key === 'tools'
        ? {
            register: (definition: Registered) => {
              tools.set(definition.name, definition)
              return () => tools.delete(definition.name)
            },
          }
        : undefined,
  } as unknown as Context
  const dispose = registerAgentTools(ctx, runtime, () => undefined, () => runtime.models(), options)
  return { tools, dispose }
}

describe('agent tool registration', () => {
  it('registers the generation tools plus the deprecated aliases', () => {
    const { runtime } = fakeRuntime()
    const { tools } = register(runtime)
    expect([...tools.keys()]).toEqual([
      'media_image',
      'agnes_image',
      'media_video',
      'agnes_video',
      'media_provider_list',
      'media_provider_save',
      'media_provider_remove',
      'media_provider_test',
    ])
  })

  it('can skip the deprecated aliases', () => {
    const { runtime } = fakeRuntime()
    const { tools } = register(runtime, { legacyAliases: false })
    expect([...tools.keys()]).toEqual(['media_image', 'media_video', 'media_provider_list', 'media_provider_save', 'media_provider_remove', 'media_provider_test'])
  })

  it('disposes every registration it created', () => {
    const { runtime } = fakeRuntime()
    const { tools, dispose } = register(runtime)
    expect(tools.size).toBe(8)
    dispose()
    expect(tools.size).toBe(0)
  })
})

describe('provider tools', () => {
  it('lists providers and driver metadata without any secret value', async () => {
    const { runtime } = fakeRuntime()
    const { tools } = register(runtime)
    const result = (await tools.get('media_provider_list')!.execute({}, { signal: new AbortController().signal })) as Record<string, unknown>
    expect(result['writable']).toBe(true)
    expect(Array.isArray(result['providers'])).toBe(true)
    const text = JSON.stringify(result)
    expect(text).not.toContain('sk-')
    expect(text).toContain('apiKeyEnv')
    expect(text).toContain('AGNES_API_KEY')
  })

  it('saves a provider, writes a supplied key and reports only masked state', async () => {
    const { runtime, savedProviders, keys } = fakeRuntime()
    const { tools } = register(runtime)
    const result = (await tools.get('media_provider_save')!.execute(
      {
        id: 'house',
        driver: 'agnes',
        label: 'House',
        apiKeyEnv: 'HOUSE_KEY',
        apiKey: 'sk-super-secret',
        models: [{ id: 'house-image', kind: 'image' }],
        makeDefaultFor: ['image'],
      },
      { signal: new AbortController().signal },
    )) as Record<string, unknown>
    expect(savedProviders).toHaveLength(1)
    expect(keys[0]).toEqual({ id: 'house', role: 'apiKey', value: 'sk-super-secret' })
    const text = JSON.stringify(result)
    expect(text).not.toContain('sk-super-secret')
    expect(result['ok']).toBe(true)
    expect(text).toContain('HOUSE_KEY')
  })

  it('names the available drivers when the driver is unknown', async () => {
    const { runtime } = fakeRuntime()
    const { tools } = register(runtime)
    await expect(
      tools.get('media_provider_save')!.execute({ id: 'x', driver: 'nope' }, { signal: new AbortController().signal }),
    ).rejects.toMatchObject({ code: 'driver-unknown' })
  })

  it('reports test checks from the runtime', async () => {
    const { runtime } = fakeRuntime()
    const { tools } = register(runtime)
    const result = (await tools.get('media_provider_test')!.execute({ id: 'agnes', live: true }, { signal: new AbortController().signal })) as { ok: boolean }
    expect(result.ok).toBe(true)
  })
})

describe('generation tools with providers', () => {
  it('maps a qualified model to provider + raw id', async () => {
    const { runtime, generated } = fakeRuntime()
    const { tools } = register(runtime)
    await tools.get('media_image')!.execute({ prompt: 'a red apple', model: modelKey('agnes', 'agnes-image-2.5-flash') }, { signal: new AbortController().signal })
    expect(generated[0]).toMatchObject({ provider: 'agnes', model: 'agnes-image-2.5-flash', size: '1K', ratio: '1:1' })
  })

  it('accepts a bare model id while it is unambiguous', async () => {
    const { runtime, generated } = fakeRuntime()
    const { tools } = register(runtime)
    await tools.get('media_video')!.execute({ prompt: 'animate it', model: 'agnes-video-2.5' }, { signal: new AbortController().signal })
    expect(generated[0]).toMatchObject({ provider: 'agnes', model: 'agnes-video-2.5', mode: 'text' })
  })

  it('refuses an ambiguous bare id with the qualified choices', async () => {
    const { runtime } = fakeRuntime()
    const { tools } = register(runtime)
    // Two providers exposing the same upstream id is exactly the ambiguity a
    // bare id cannot resolve; the message must name the qualified options.
    const models = [
      { ...systemModels()[0]!, providerId: 'a', key: 'a/agnes-image-2.5-flash' },
      { ...systemModels()[0]!, providerId: 'b', key: 'b/agnes-image-2.5-flash' },
    ]
    const { tools: tools2 } = (() => {
      const captured = new Map<string, Registered>()
      const ctx = {
        get: () => ({ register: (definition: Registered) => (captured.set(definition.name, definition), () => undefined) }),
      } as unknown as Context
      registerAgentTools(ctx, { ...runtime, models: () => models } as unknown as StudioRuntime, () => undefined, () => models)
      return { tools: captured }
    })()
    void tools
    await expect(tools2.get('media_image')!.execute({ prompt: 'x', model: 'agnes-image-2.5-flash' }, { signal: new AbortController().signal })).rejects.toMatchObject({
      code: 'invalid-model',
    })
  })
})
