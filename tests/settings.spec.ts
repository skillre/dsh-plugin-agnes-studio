/**
 * Tests for the configurable model catalog: the volatile Config field, the
 * normalization rules, and the settings-port write path.
 *
 * These matter because the catalog is the one configuration the user can change
 * while the plugin is RUNNING. A failure here does not show up as a crash; it
 * shows up as a panel that offers a model the Host refuses, or a Save that
 * claims success while the profile was never written.
 */

import type { Context } from '@deepseek-ai/cordis'
import { describe, expect, it } from 'vitest'
import { Config, createModelSettings, resolveConfig } from '../src/index.js'
import { BUILTIN_MODELS, modelConfigToSpecs, normalizeModels, type ModelConfig } from '../src/types.js'

/** Read the resolved volatile field out of a schemastery result. */
function resolveRaw(raw: unknown): { models: { get(): unknown } } {
  return (Config as unknown as (value: unknown) => { models: { get(): unknown } })(raw)
}

/** A complete catalog entry, with overrides. */
function model(patch: Partial<ModelConfig> = {}): ModelConfig {
  return {
    id: 'my-image',
    kind: 'image',
    label: 'Mine',
    note: '',
    sizes: ['512'],
    ratios: ['1:1'],
    modes: [],
    seconds: [],
    maxImages: 2,
    supportsVideoReference: false,
    supportsAudioReference: false,
    ...patch,
  }
}

/** A settings service double that records the writes it receives. */
function fakeSettings(options: { writable?: boolean; revision?: number } = {}) {
  const writes: Array<{ ns: string; patch: unknown; revision: number | undefined }> = []
  const service = {
    writable: options.writable ?? true,
    describe: () => [{ ns: 'skillre-agnes-studio', revision: options.revision ?? 7, value: {} }],
    update: async (ns: string, patch: object, revision?: number) => {
      writes.push({ ns, patch, revision })
    },
  }
  return { service, writes }
}

/** The minimal context `createModelSettings` reads. */
function fakeContext(services: Record<string, unknown>): Context {
  return { get: (key: string) => services[key] } as unknown as Context
}

describe('the models config field', () => {
  it('is a volatile field, which is what makes live settings work', () => {
    const resolved = resolveRaw({})
    expect(typeof resolved.models.get).toBe('function')
    expect(resolved.models.get()).toEqual([])
  })

  it('validates a hand-written catalog and fills the declared defaults', () => {
    const resolved = resolveRaw({ models: [{ id: 'm', kind: 'video' }] })
    const models = resolved.models.get() as ModelConfig[]
    expect(models).toHaveLength(1)
    expect(models[0]).toMatchObject({ id: 'm', kind: 'video', maxImages: 8 })
  })

  it('rejects an entry with no id or an unknown kind', () => {
    expect(() => resolveRaw({ models: [{ kind: 'image' }] })).toThrow()
    expect(() => resolveRaw({ models: [{ id: 'x', kind: 'audio' }] })).toThrow()
  })

  it('re-resolves the ALREADY-resolved config the Loader hands to apply', () => {
    // Regression: `apply` calls resolveConfig on a config the Loader already
    // resolved, where `models` is a volatile REFERENCE. Feeding that object back
    // through schemastery naively throws "expected array but got object", which
    // would make the plugin fail to mount on every real install.
    const loaderResolved = resolveRaw({ models: [{ id: 'm', kind: 'image' }] })
    const plain = resolveConfig(loaderResolved)
    expect(plain.models.map((entry) => entry.id)).toEqual(['m'])
  })
})

describe('catalog normalization', () => {
  it('falls back to the shipped catalog for an empty list', () => {
    expect(normalizeModels([])).toBe(BUILTIN_MODELS)
    expect(normalizeModels(undefined)).toBe(BUILTIN_MODELS)
  })

  it('keeps declared values and fills missing capability fields from the kind', () => {
    const [image] = normalizeModels([{ id: 'm', kind: 'image', sizes: ['512'], ratios: [] }])
    expect(image).toMatchObject({ id: 'm', sizes: ['512'] })
    expect(image?.ratios.length).toBeGreaterThan(0)
  })

  it('drops duplicate and unusable ids instead of registering them twice', () => {
    const models = normalizeModels([
      { id: 'same', kind: 'image' },
      { id: 'same', kind: 'image' },
      { id: '   ', kind: 'image' },
    ])
    expect(models.map((entry) => entry.id)).toEqual(['same'])
  })

  it('clamps maxImages and drops non-integer durations', () => {
    const [video] = normalizeModels([{ id: 'v', kind: 'video', maxImages: 99, seconds: [3, 3, 2.5, 0, 7] }])
    expect(video?.maxImages).toBe(12)
    expect(video?.seconds).toEqual([3, 7])
  })
})

describe('catalog validation for a save', () => {
  it('accepts a complete catalog', () => {
    expect(modelConfigToSpecs([model()]).errors).toEqual([])
  })

  it('names the exact problem instead of repairing a user-entered row', () => {
    const { errors } = modelConfigToSpecs([model({ sizes: [] })])
    expect(errors.join(' ')).toMatch(/分辨率/)
    expect(modelConfigToSpecs([model(), model()]).errors.join(' ')).toMatch(/重复/)
  })
})

describe('the settings write path', () => {
  it('reports a read-only profile instead of failing the page', async () => {
    const { service } = fakeSettings({ writable: false })
    const port = createModelSettings(fakeContext({ settings: service }), { id: 'skillre-agnes-studio' }, () => BUILTIN_MODELS, () => false)
    const config = await port.read()
    expect(config.writable).toBe(false)
    expect(config.custom).toBe(false)
    expect(config.writeError).toBeTypeOf('string')
  })

  it('writes the catalog through the settings service with the revision it read', async () => {
    const { service, writes } = fakeSettings({ revision: 42 })
    const port = createModelSettings(fakeContext({ settings: service }), { id: 'skillre-agnes-studio' }, () => BUILTIN_MODELS, () => true)
    await port.save([model()])
    expect(writes).toHaveLength(1)
    expect(writes[0]).toMatchObject({ ns: 'skillre-agnes-studio', revision: 42 })
    expect(writes[0]?.patch).toEqual({ models: [model()] })
  })

  it('addresses a bundle-inserted row by its own id, not the path-qualified entry id', async () => {
    // Regression from a real-DSH mount: a row inserted by a bundle patch has
    // entry.id `include:skillre-agnes-studio`, while the settings namespace is
    // the row's own `options.id`. Using the former failed every save with
    // `No configurable plugin entry "include:skillre-agnes-studio"`.
    const { service, writes } = fakeSettings()
    const entry = { id: 'include:skillre-agnes-studio', options: { id: 'skillre-agnes-studio' } }
    const port = createModelSettings(fakeContext({ settings: service }), entry, () => BUILTIN_MODELS, () => true)
    await port.save([model()])
    expect(writes[0]?.ns).toBe('skillre-agnes-studio')
  })

  it('resets by writing the empty sentinel, not a copy of the defaults', async () => {
    const { service, writes } = fakeSettings()
    const port = createModelSettings(fakeContext({ settings: service }), { id: 'skillre-agnes-studio' }, () => BUILTIN_MODELS, () => true)
    await port.save(null)
    expect(writes[0]?.patch).toEqual({ models: [] })
  })

  it('refuses an invalid catalog before touching the profile', async () => {
    const { service, writes } = fakeSettings()
    const port = createModelSettings(fakeContext({ settings: service }), { id: 'skillre-agnes-studio' }, () => BUILTIN_MODELS, () => true)
    await expect(port.save([model({ sizes: [] })])).rejects.toMatchObject({ code: 'invalid-parameter' })
    expect(writes).toHaveLength(0)
  })

  it('explains a deployment without a settings service', async () => {
    const port = createModelSettings(fakeContext({}), { id: 'skillre-agnes-studio' }, () => BUILTIN_MODELS, () => false)
    expect((await port.read()).writable).toBe(false)
    await expect(port.save([model()])).rejects.toMatchObject({ code: 'storage-failed' })
  })
})
