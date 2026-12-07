/**
 * The built-in driver registry.
 *
 * Static imports keep the registry synchronous (a driver must be available on the
 * first request after a settings save) and make the dependency explicit: adding a
 * vendor means adding one line here plus its driver file.
 */

import type { DriverRegistry, MediaDriver } from './types.js'
import { createAgnesDriver } from './drivers/agnes.js'
import { createArkDriver } from './drivers/ark.js'
import { createDashscopeDriver } from './drivers/dashscope.js'
import { createOpenaiDriver } from './drivers/openai.js'
import { createKlingDriver } from './drivers/kling.js'

/** Build the registry over an explicit driver list (tests inject their own). */
export function createDriverRegistry(drivers: readonly MediaDriver[] = builtinDrivers()): DriverRegistry {
  const byId = new Map<string, MediaDriver>()
  for (const driver of drivers) byId.set(driver.id, driver)
  return {
    get: (id) => byId.get(id),
    list: () => [...byId.values()],
  }
}

/** The drivers this release ships. */
export function builtinDrivers(): readonly MediaDriver[] {
  return [createAgnesDriver(), createArkDriver(), createDashscopeDriver(), createOpenaiDriver(), createKlingDriver()]
}
