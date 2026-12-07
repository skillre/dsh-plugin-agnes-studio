/**
 * Client entry of Agnes Studio.
 *
 * Registers two surfaces on the plugin's own Fiber:
 * - `sidebar.panellist` — the left-sidebar entry (a list slot, so the shell
 *   orders it among the shipped panels and selects it through `ctx.layout`);
 * - `main` — the studio page keyed by the same panel id, so selecting the entry
 *   swaps the centre column to the studio.
 *
 * The dictionaries are registered through the shared locale service, so the panel
 * follows the GUI language without a reload. The module imports nothing but
 * `react` from the browser module table; every relative import is bundled by
 * `scripts/build-client.mjs`.
 */

import { createApi } from './api.js'
import type { ClientApi } from './api.js'
import type { ClientContext, Disposer } from './contracts.js'
import { en, NAMESPACE, zh } from './text.js'
import type { Translate } from './text.js'
import { SidebarGlyph, StudioPage } from './view.js'
import { AgnesSettingsPage, SettingsIcon } from './settings.js'
import { PANEL_ID } from '../types.js'

/** Services this module cannot run without. */
export const inject = ['slots', 'locale', 'connection']

/** The sidebar entry slot (list) and the centre column slot (keyed). */
const SIDEBAR_SLOT = 'sidebar.panellist'
const MAIN_SLOT = 'main'
/** The DSH Settings page list, and its optional icon list addressed by section id. */
const SETTINGS_SLOT = 'settings.section'
const SETTINGS_ICON_SLOT = 'settings.section.icon'
/** Nav position: after the shipped sections and the other skillre plugins. */
const SETTINGS_ORDER = 33

/**
 * Register the plugin's dictionaries for both shipped locales.
 *
 * ONE call with both locales: the locale service's `register(ns, { zh, en })`
 * shape is the verified contract, and a second call for the same namespace risks
 * replacing the first. A failure here is contained — a stale bundle generation
 * can still hold the namespace, and losing the dictionary only degrades copy to
 * readable key text instead of blanking the page.
 */
function registerDictionaries(ctx: ClientContext): Disposer | undefined {
  try {
    return ctx.locale.register(NAMESPACE, { zh: { ...zh }, en: { ...en } })
  } catch {
    return undefined
  }
}

export function apply(ctx: ClientContext): void {
  const lifetime = new AbortController()
  const t = ctx.locale.bind(NAMESPACE) as Translate
  const api: ClientApi = createApi(ctx.connection, lifetime.signal)

  // The dictionary belongs to the same Fiber effect as the lifetime, so a failure
  // while binding can never strand a registration.
  ctx.effect(() => {
    const disposeDictionary = registerDictionaries(ctx)
    return () => {
      lifetime.abort()
      try {
        disposeDictionary?.()
      } catch {
        // The Fiber may already have collected the dictionary.
      }
    }
  }, 'skillre-agnes-studio client lifetime')

  ctx.effect(
    () =>
      ctx.slots.inject(SIDEBAR_SLOT, () =>
        ctx.slots.register({ name: SIDEBAR_SLOT, id: PANEL_ID, order: 31, label: () => t('nav') }, SidebarGlyph),
      ),
    'skillre-agnes-studio sidebar entry',
  )

  ctx.effect(
    () =>
      ctx.slots.inject(MAIN_SLOT, () =>
        ctx.slots.register({ name: MAIN_SLOT, key: PANEL_ID }, () => <StudioPage api={api} locale={ctx.locale} t={t} />),
      ),
    'skillre-agnes-studio studio page',
  )

  // Configuration lives in DSH Settings, as its own section: the model catalog
  // and the key state are plugin configuration, not creation tools. The Host
  // suppresses the schema-derived auto page for this row in `apply`.
  ctx.effect(
    () =>
      ctx.slots.inject(SETTINGS_SLOT, () =>
        ctx.slots.register(
          { name: SETTINGS_SLOT, id: PANEL_ID, order: SETTINGS_ORDER, label: () => t('settings.nav') },
          () => <AgnesSettingsPage api={api} t={t} locale={ctx.locale} />,
        ),
      ),
    'skillre-agnes-studio settings section',
  )

  ctx.effect(
    () =>
      ctx.slots.inject(SETTINGS_ICON_SLOT, () =>
        ctx.slots.register(
          { name: SETTINGS_ICON_SLOT, id: PANEL_ID, order: SETTINGS_ORDER },
          ({ size, active }: { size: number; active: boolean }) => <SettingsIcon size={size} active={active} />,
        ),
      ),
    'skillre-agnes-studio settings icon',
  )
}
