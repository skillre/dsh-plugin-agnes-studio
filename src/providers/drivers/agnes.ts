/**
 * The built-in Agnes driver.
 *
 * Agnes was the plugin's only vendor before providers existed, so this driver is
 * a thin adapter over the already-verified `createClient` implementation: same
 * paths, same body fields, same poll endpoint. Keeping it as a driver (instead of
 * a special case in the runtime) is what proved the abstraction before the other
 * four vendors were added.
 */

import { createClient } from '../../agnes.js'
import { BUILTIN_MODELS } from '../../types.js'
import type { DriverEnv, MediaDriver, ProviderClient } from '../types.js'
import { toProviderModelConfig } from '../catalog.js'

/** Driver id stored in configuration. */
export const AGNES_DRIVER_ID = 'agnes'

/** Create the Agnes driver. */
export function createAgnesDriver(): MediaDriver {
  return {
    id: AGNES_DRIVER_ID,
    label: 'Agnes AI',
    kinds: ['image', 'video'],
    auth: {
      defaultKind: 'bearer',
      supported: ['bearer', 'header'],
      secretRoles: ['apiKey'],
    },
    defaultBaseUrl: 'https://apihub.agnes-ai.com/v1',
    defaultTimeoutMs: 900_000,
    defaultModels: BUILTIN_MODELS.map(toProviderModelConfig),
    createClient(env: DriverEnv): ProviderClient {
      // The legacy client validates against the provider-scoped catalog (raw
      // model ids), so validation stays in ONE place for this vendor.
      return createClient({
        baseUrl: env.provider.baseUrl,
        resolveKey: async () => env.secrets.apiKey,
        fetchImpl: env.fetchImpl,
        imageTimeoutMs: env.imageTimeoutMs,
        videoTimeoutMs: env.provider.timeoutMs,
        pollIntervalMs: env.pollIntervalMs,
        maxMediaBytes: env.maxMediaBytes,
        models: () => env.provider.models,
        sleep: env.sleep,
      })
    },
  }
}
