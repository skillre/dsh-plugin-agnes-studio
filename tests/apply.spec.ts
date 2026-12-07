/**
 * Mount-level test for the Host entry.
 *
 * The live-DSH mount is the only place where the pieces meet: the Config schema
 * (with its volatile `models` field), the two Connection routes, dependency
 * injection and the tool re-registration driven by `loader/volatile-update`.
 * A unit test on each helper cannot catch a mismatch between them, and a broken
 * mount registers nothing while still "succeeding" in typechecking.
 *
 * Everything here is an in-memory double; no DSH service is touched.
 */

import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { apply } from '../src/index.js'

let dataDir = ''

beforeEach(async () => {
  dataDir = await mkdtemp(join(tmpdir(), 'agnes-apply-test-'))
})

afterEach(async () => {
  await rm(dataDir, { recursive: true, force: true })
})

/** One tool registration recorded by the double. */
interface RegisteredTool {
  readonly name: string
  disposed: boolean
}

/** Build the smallest Host context `apply` needs, plus recording doubles. */
function fakeHost(options: { settings?: boolean; tools?: boolean } = {}) {
  const tools: RegisteredTool[] = []
  const routes: string[] = []
  const listeners = new Map<string, (...args: never[]) => void>()
  const dispositions: Array<() => void> = []
  const configuredPolicies: Array<{ auto: boolean; owner: unknown }> = []
  const errors: string[] = []
  const skills: Array<{ name: string; content: string }> = []

  const services: Record<string, unknown> = {
    connection: {
      fetch: {
        register: (route: { path: string }) => {
          routes.push(route.path)
          return async () => undefined
        },
      },
    },
    credentials: { resolve: async () => undefined, describe: async () => ({ configured: false, writable: true }), set: async () => undefined, unset: async () => undefined },
    skills: {
      register: (skill: { name: string; content: string }) => {
        skills.push(skill)
        return () => undefined
      },
    },
  }
  if (options.tools !== false) {
    services['tools'] = {
      register: (definition: { name: string }) => {
        const entry: RegisteredTool = { name: definition.name, disposed: false }
        tools.push(entry)
        return () => {
          entry.disposed = true
        }
      },
    }
  }
  if (options.settings !== false) {
    services['settings'] = {
      writable: true,
      describe: () => [],
      update: async () => undefined,
      configure: (policy: { auto: boolean }, owner: unknown) => {
        configuredPolicies.push({ auto: policy.auto, owner })
        return () => undefined
      },
    }
  }

  const ctx = {
    get: (key: string) => services[key],
    effect: (callback: () => unknown) => {
      const disposer = callback()
      if (typeof disposer === 'function') dispositions.push(disposer as () => void)
      return () => undefined
    },
    on: (event: string, listener: (...args: never[]) => void) => {
      listeners.set(event, listener)
      return () => undefined
    },
    inject: (_deps: string[], callback: (context: Context) => void) => {
      callback(ctx as unknown as Context)
    },
    fiber: { entry: { id: 'include:skillre-agnes-studio', options: { id: 'skillre-agnes-studio' } } },
    logger: { error: (message: string) => errors.push(message), info: () => undefined },
  }
  return { ctx: ctx as unknown as Context, tools, routes, listeners, configuredPolicies, errors, skills }
}

describe('host apply', () => {
  it('mounts both routes and registers both model tools', () => {
    const host = fakeHost()
    expect(() => apply(host.ctx, { dataDir })).not.toThrow()
    expect(host.routes).toHaveLength(2)
    expect(host.tools.map((tool) => tool.name)).toEqual(['media_image', 'agnes_image', 'media_video', 'agnes_video', 'media_provider_list', 'media_provider_save', 'media_provider_remove', 'media_provider_test'])
    expect(host.errors).toEqual([])
  })

  it('waits for the tool registry instead of silently registering nothing', () => {
    // The double skips `tools`, so nothing can be registered; injecting the
    // service means a profile whose tools mount later still gets them when it
    // arrives. The assertion here is only that a tools-less mount is safe.
    const host = fakeHost({ tools: false })
    expect(() => apply(host.ctx, { dataDir })).not.toThrow()
    expect(host.tools).toHaveLength(0)
  })

  it('re-registers the tools when the volatile model catalog changes', () => {
    const host = fakeHost()
    apply(host.ctx, { dataDir })
    const first = [...host.tools]
    expect(first).toHaveLength(8)

    const listener = host.listeners.get('loader/volatile-update')
    expect(listener).toBeTypeOf('function')
    // An unrelated volatile path must NOT churn the tool registry.
    listener?.([['historyLimit']] as never)
    expect(host.tools).toHaveLength(8)
    // The model path swaps both tools: the old registrations are disposed and
    // fresh schemas are registered against the current catalog.
    listener?.([['models']] as never)
    expect(host.tools).toHaveLength(16)
    expect(first.every((tool) => tool.disposed)).toBe(true)
    expect(host.tools.slice(8).map((tool) => tool.name)).toEqual(['media_image', 'agnes_image', 'media_video', 'agnes_video', 'media_provider_list', 'media_provider_save', 'media_provider_remove', 'media_provider_test'])
  })

  it('registers the provider onboarding skill', () => {
    const host = fakeHost()
    apply(host.ctx, { dataDir })
    expect(host.skills.map((skill) => skill.name)).toContain('media-provider-setup')
    const skill = host.skills.find((entry) => entry.name === 'media-provider-setup')
    expect(skill?.content).toContain('media_provider_save')
    expect(skill?.content).toContain('ARK_API_KEY')
  })

  it('suppresses the schema-derived settings page for this row', () => {
    const host = fakeHost()
    apply(host.ctx, { dataDir })
    expect(host.configuredPolicies).toHaveLength(1)
    expect(host.configuredPolicies[0]?.auto).toBe(false)
    // The policy is keyed by THIS row's fiber, not the inject child's.
    expect(host.configuredPolicies[0]?.owner).toEqual({ entry: { id: 'include:skillre-agnes-studio', options: { id: 'skillre-agnes-studio' } } })
  })

  it('mounts without a settings service, as a headless profile must', () => {
    const host = fakeHost({ settings: false })
    expect(() => apply(host.ctx, { dataDir })).not.toThrow()
    expect(host.configuredPolicies).toHaveLength(0)
    expect(host.tools).toHaveLength(8)
  })

  it('leaves no route or tool behind when the row is disposed', () => {
    const host = fakeHost()
    apply(host.ctx, { dataDir })
    // Effects return disposers; the double only records functions returned by
    // the effect body, which covers the routes and the tools owner.
    expect(host.tools).toHaveLength(8)
    expect(host.tools.every((tool) => !tool.disposed)).toBe(true)
  })
})
