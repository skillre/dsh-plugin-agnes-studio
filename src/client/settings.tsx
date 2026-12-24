/**
 * Media Studio's DSH Settings page: providers, their models, API-key references
 * and the default model for each capability.
 *
 * This is the ONE configuration surface. It lives in DSH Settings rather than in
 * the studio page so configuration is not mixed with creation, and it talks to
 * the Host through the plugin's own Connection route: the Host is the only half
 * that can validate against the Config schema, write the profile, reach the DSH
 * credentials store and probe an endpoint.
 *
 * Saving is LIVE. The provider fields are volatile, so DSH commits them into the
 * running plugin without a restart: in-flight generations keep running and the
 * tools are re-registered with the new model ids.
 *
 * Keys are special: they are NOT part of the saved draft. The page writes one key
 * at a time through the Host, which stores it in the DSH credentials service and
 * answers only with a masked "configured" state. The input is never echoed back.
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import type { JSX } from 'react'
import type { ClientApi } from './api.js'
import { ActionError } from './api.js'
import type { ClientLocaleLike } from './contracts.js'
import type { Translate } from './text.js'
import { StudioStyles } from './styles.js'
import {
  DEFAULT_PROVIDER_ID,
  PROVIDER_AUTH_KINDS,
  PROVIDER_ID_PATTERN,
  emptyProviderConfig,
  modelKey,
  parseJsonObject,
  type DriverInfo,
  type ProviderAuthKind,
  type ProviderConfig,
  type ProviderKeyStatus,
  type ProviderModelConfig,
  type ProviderTestResult,
  type ProviderView,
  type ProvidersConfig,
} from '../types.js'

/** Props the settings section receives; the page owns its own data. */
export interface AgnesSettingsPageProps {
  readonly api: ClientApi
  readonly t: Translate
  /** Optional so tests can render the page without the locale service. */
  readonly locale?: ClientLocaleLike
}

/** Re-render when the GUI language changes, so the page follows it live. */
function useLocaleRevision(locale: ClientLocaleLike | undefined): void {
  const [, setRevision] = useState(() => locale?.getSnapshot().revision ?? 0)
  useEffect(() => {
    if (locale === undefined) return
    const update = (): void => setRevision(locale.getSnapshot().revision)
    update()
    return locale.subscribe(update)
  }, [locale])
}

/** One editable model row. List fields are raw text so typing never re-serializes. */
interface ModelDraft {
  readonly key: string
  id: string
  kind: 'image' | 'video'
  label: string
  note: string
  sizes: string
  ratios: string
  modes: string
  seconds: string
  maxImages: string
  supportsVideoReference: boolean
  supportsAudioReference: boolean
  extra: string
}

/** One editable provider row. `keyInput` is transient and never saved. */
interface ProviderDraft {
  readonly key: string
  id: string
  label: string
  driver: string
  baseUrl: string
  enabled: boolean
  apiKeyEnv: string
  secretKeyEnv: string
  authType: ProviderAuthKind
  headerName: string
  headerPrefix: string
  queryParam: string
  allowPrivate: boolean
  headers: string
  params: string
  timeoutMs: string
  models: ModelDraft[]
  keyInput: string
  secretKeyInput: string
}

let draftSeq = 0
function nextKey(): string {
  draftSeq += 1
  return `p${String(draftSeq)}`
}

/** Split a comma/newline separated list, dropping blanks. */
function splitList(text: string): string[] {
  return text
    .split(/[,，\n]+/)
    .map((part) => part.trim())
    .filter((part) => part !== '')
}

/** Split the duration field into positive integers. */
function splitSeconds(text: string): number[] {
  return splitList(text)
    .map((part) => Number(part))
    .filter((value) => Number.isInteger(value) && value >= 1 && value <= 60)
}

/** Draft → wire model. */
function modelFromDraft(draft: ModelDraft): ProviderModelConfig {
  return {
    id: draft.id.trim(),
    kind: draft.kind,
    label: draft.label.trim(),
    note: draft.note.trim(),
    sizes: splitList(draft.sizes),
    ratios: splitList(draft.ratios),
    modes: draft.kind === 'video' ? splitList(draft.modes) : [],
    seconds: draft.kind === 'video' ? splitSeconds(draft.seconds) : [],
    maxImages: draft.maxImages.trim() === '' ? 8 : Math.min(12, Math.max(0, Number(draft.maxImages) || 0)),
    supportsVideoReference: draft.kind === 'video' && draft.supportsVideoReference,
    supportsAudioReference: draft.kind === 'video' && draft.supportsAudioReference,
    extra: draft.extra.trim(),
  }
}

/** Draft → wire provider (models included; secrets never included). */
function providerFromDraft(draft: ProviderDraft): ProviderConfig {
  return {
    id: draft.id.trim().toLowerCase(),
    label: draft.label.trim(),
    driver: draft.driver,
    baseUrl: draft.baseUrl.trim(),
    enabled: draft.enabled,
    apiKeyEnv: draft.apiKeyEnv.trim(),
    secretKeyEnv: draft.secretKeyEnv.trim(),
    authType: draft.authType,
    headerName: draft.headerName.trim(),
    headerPrefix: draft.headerPrefix,
    queryParam: draft.queryParam.trim(),
    allowPrivate: draft.allowPrivate,
    headers: draft.headers.trim(),
    params: draft.params.trim(),
    timeoutMs: Number(draft.timeoutMs) >= 0 ? Math.floor(Number(draft.timeoutMs)) : 0,
    models: draft.models.map(modelFromDraft),
  }
}

/** Wire model → draft. */
function draftFromModel(model: ProviderModelConfig): ModelDraft {
  return {
    key: nextKey(),
    id: model.id,
    kind: model.kind,
    label: model.label,
    note: model.note,
    sizes: model.sizes.join(', '),
    ratios: model.ratios.join(', '),
    modes: model.modes.join(', '),
    seconds: model.seconds.join(', '),
    maxImages: String(model.maxImages),
    supportsVideoReference: model.supportsVideoReference,
    supportsAudioReference: model.supportsAudioReference,
    extra: model.extra,
  }
}

/** View → draft. */
function draftFromView(view: ProviderView): ProviderDraft {
  const config = view.config
  return {
    key: nextKey(),
    id: config.id,
    label: config.label,
    driver: config.driver,
    baseUrl: config.baseUrl,
    enabled: config.enabled,
    apiKeyEnv: config.apiKeyEnv,
    secretKeyEnv: config.secretKeyEnv,
    authType: config.authType,
    headerName: config.headerName,
    headerPrefix: config.headerPrefix,
    queryParam: config.queryParam,
    allowPrivate: config.allowPrivate,
    headers: config.headers,
    params: config.params,
    timeoutMs: String(config.timeoutMs),
    models: config.models.map(draftFromModel),
    keyInput: '',
    secretKeyInput: '',
  }
}

/** A fresh model row. */
function newModelDraft(kind: 'image' | 'video'): ModelDraft {
  return {
    key: nextKey(),
    id: '',
    kind,
    label: '',
    note: '',
    sizes: kind === 'image' ? '1K, 2K' : '720P',
    ratios: kind === 'image' ? '1:1, 16:9' : '16:9',
    modes: kind === 'video' ? 'text' : '',
    seconds: kind === 'video' ? '5, 10' : '',
    maxImages: kind === 'image' ? '4' : '1',
    supportsVideoReference: false,
    supportsAudioReference: false,
    extra: '',
  }
}

/** Client-side validation; the Host validates again and is authoritative. */
function validateDrafts(drafts: readonly ProviderDraft[], drivers: readonly DriverInfo[], t: Translate): string[] {
  const errors: string[] = []
  const ids = new Set<string>()
  for (const [index, draft] of drafts.entries()) {
    const row = draft.id.trim() === '' ? t('settings.provider.row', { index: index + 1 }) : draft.id
    if (!PROVIDER_ID_PATTERN.test(draft.id.trim())) errors.push(t('settings.provider.error.id', { row }))
    else if (ids.has(draft.id.trim())) errors.push(t('settings.provider.error.duplicate', { id: draft.id.trim() }))
    else ids.add(draft.id.trim())
    if (drivers.every((driver) => driver.id !== draft.driver)) errors.push(t('settings.provider.error.driver', { row }))
    for (const [field, label] of [['headers', 'headers'], ['params', 'params']] as const) {
      if (draft[field].trim() !== '' && parseJsonObject(draft[field]).error !== undefined) {
        errors.push(t('settings.provider.error.json', { row, field: label }))
      }
    }
    const modelIds = new Set<string>()
    for (const model of draft.models) {
      if (model.id.trim() === '') errors.push(t('settings.provider.error.modelId', { row }))
      else if (modelIds.has(model.id.trim())) errors.push(t('settings.provider.error.modelDuplicate', { row, id: model.id.trim() }))
      else modelIds.add(model.id.trim())
      if (model.extra.trim() !== '' && parseJsonObject(model.extra).error !== undefined) {
        errors.push(t('settings.provider.error.json', { row: `${model.id || '?'} extra`, field: 'extra' }))
      }
    }
  }
  return errors
}

/** Human message for a failed settings call. */
function failureMessage(t: Translate, cause: unknown): string {
  if (cause instanceof ActionError && cause.message !== '') return cause.message
  if (cause instanceof Error && cause.message !== '') return cause.message
  return t('settings.failed')
}

/** Confirm a destructive action without assuming `window.confirm` exists. */
function confirmAction(message: string): boolean {
  try {
    return globalThis.confirm(message)
  } catch {
    return false
  }
}

/** The key badge one provider card shows. */
function keyBadge(t: Translate, status: ProviderKeyStatus | undefined): { text: string; ok: boolean } {
  if (status === undefined) return { text: t('settings.key.unknown'), ok: false }
  if (!status.configured) return { text: t('settings.key.missing'), ok: false }
  return { text: status.source === undefined ? t('settings.key.configured') : t('settings.key.configuredSource', { source: status.source }), ok: true }
}

/** The icon DSH shows beside the settings section, matching the studio brand. */
export function SettingsIcon({ size = 16, active = false }: { readonly size?: number; readonly active?: boolean }): JSX.Element {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <defs>
        <linearGradient id="agnesSettingsMark" x1="3" y1="3" x2="21" y2="21" gradientUnits="userSpaceOnUse">
          <stop stopColor="#4f46e5" />
          <stop offset="1" stopColor="#0ea5e9" />
        </linearGradient>
      </defs>
      <rect x="3" y="3" width="18" height="18" rx="5.5" fill="url(#agnesSettingsMark)" opacity={active ? 1 : 0.9} />
      <path d="M8.2 13.6l2.4-2.45 1.9 1.95 3.3-3.35" stroke="#fff" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx="12" cy="12" r="8.2" stroke="#fff" strokeOpacity="0.34" strokeWidth="1.1" />
    </svg>
  )
}

/** One editable model row inside a provider card. */
function ModelRow(props: {
  readonly draft: ModelDraft
  readonly t: Translate
  readonly disabled: boolean
  readonly onChange: (patch: Partial<ModelDraft>) => void
  readonly onRemove: () => void
}): JSX.Element {
  const { draft, t, disabled, onChange, onRemove } = props
  return (
    <div className="agnesSet__model">
      <div className="agnesSet__modelHead">
        <span className={`agnesSet__kind agnesSet__kind--${draft.kind}`}>{draft.kind === 'image' ? t('settings.kind.image') : t('settings.kind.video')}</span>
        <input className="agnesSet__input agnesSet__input--id" value={draft.id} disabled={disabled} spellCheck={false} placeholder="model-id" onChange={(event) => onChange({ id: event.target.value })} />
        <input className="agnesSet__input" value={draft.label} disabled={disabled} placeholder={t('settings.field.label')} onChange={(event) => onChange({ label: event.target.value })} />
        <button type="button" className="agnesSet__remove" disabled={disabled} aria-label={t('settings.remove')} title={t('settings.remove')} onClick={onRemove}>
          ×
        </button>
      </div>
      <div className="agnesSet__grid agnesSet__grid--three">
        <label className="agnesSet__field">
          <span className="agnesSet__label">{t('settings.field.sizes')}</span>
          <input className="agnesSet__input" value={draft.sizes} disabled={disabled} onChange={(event) => onChange({ sizes: event.target.value })} />
        </label>
        <label className="agnesSet__field">
          <span className="agnesSet__label">{t('settings.field.ratios')}</span>
          <input className="agnesSet__input" value={draft.ratios} disabled={disabled} onChange={(event) => onChange({ ratios: event.target.value })} />
        </label>
        <label className="agnesSet__field">
          <span className="agnesSet__label">{t('settings.field.maxImages')}</span>
          <input className="agnesSet__input" type="number" min={0} max={12} value={draft.maxImages} disabled={disabled} onChange={(event) => onChange({ maxImages: event.target.value })} />
        </label>
      </div>
      {draft.kind === 'video' ? (
        <div className="agnesSet__grid agnesSet__grid--three">
          <label className="agnesSet__field">
            <span className="agnesSet__label">{t('settings.field.modes')}</span>
            <input className="agnesSet__input" value={draft.modes} disabled={disabled} placeholder="text, image, keyframe" onChange={(event) => onChange({ modes: event.target.value })} />
          </label>
          <label className="agnesSet__field">
            <span className="agnesSet__label">{t('settings.field.seconds')}</span>
            <input className="agnesSet__input" value={draft.seconds} disabled={disabled} placeholder="5, 10" onChange={(event) => onChange({ seconds: event.target.value })} />
          </label>
          <div className="agnesSet__toggles">
            <label className="agnesSet__check">
              <input type="checkbox" checked={draft.supportsVideoReference} disabled={disabled} onChange={(event) => onChange({ supportsVideoReference: event.target.checked })} />
              {t('settings.field.videoRef')}
            </label>
            <label className="agnesSet__check">
              <input type="checkbox" checked={draft.supportsAudioReference} disabled={disabled} onChange={(event) => onChange({ supportsAudioReference: event.target.checked })} />
              {t('settings.field.audioRef')}
            </label>
          </div>
        </div>
      ) : null}
      <label className="agnesSet__field">
        <span className="agnesSet__label">{t('settings.field.extra')}</span>
        <input className="agnesSet__input" value={draft.extra} disabled={disabled} spellCheck={false} placeholder='{"quality":"high","watermark":false}' onChange={(event) => onChange({ extra: event.target.value })} />
      </label>
    </div>
  )
}

/** The settings section page. */
export function AgnesSettingsPage({ api, t, locale }: AgnesSettingsPageProps): JSX.Element {
  useLocaleRevision(locale)
  const [config, setConfig] = useState<ProvidersConfig | null>(null)
  const [drafts, setDrafts] = useState<ProviderDraft[] | null>(null)
  const [defaultImage, setDefaultImage] = useState('')
  const [defaultVideo, setDefaultVideo] = useState('')
  const [loadError, setLoadError] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [testing, setTesting] = useState<string | null>(null)
  const [addDriver, setAddDriver] = useState('')
  const [testResult, setTestResult] = useState<{ id: string; result: ProviderTestResult } | null>(null)
  const mounted = useRef(true)

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  const adopt = useCallback((next: ProvidersConfig): void => {
    setConfig(next)
    setDrafts(next.providers.map(draftFromView))
    setDefaultImage(next.defaults.image)
    setDefaultVideo(next.defaults.video)
    setAddDriver((current) => (current !== '' ? current : (next.drivers[0]?.id ?? '')))
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    api
      .providers(controller.signal)
      .then((next) => {
        if (mounted.current) adopt(next)
      })
      .catch((cause: unknown) => {
        if (mounted.current && !controller.signal.aborted) setLoadError(failureMessage(t, cause))
      })
    return () => controller.abort()
  }, [api, adopt, t])

  const patchProvider = useCallback((key: string, patch: Partial<ProviderDraft>): void => {
    setNotice(null)
    setDrafts((current) => current?.map((draft) => (draft.key === key ? { ...draft, ...patch } : draft)) ?? current)
  }, [])

  const removeProvider = useCallback(
    (key: string): void => {
      if (!confirmAction(t('settings.provider.confirmRemove'))) return
      setNotice(null)
      setDrafts((current) => current?.filter((draft) => draft.key !== key) ?? current)
    },
    [t],
  )

  const patchModel = useCallback((providerKey: string, modelKeyValue: string, patch: Partial<ModelDraft>): void => {
    setNotice(null)
    setDrafts((current) =>
      current?.map((draft) =>
        draft.key === providerKey
          ? { ...draft, models: draft.models.map((model) => (model.key === modelKeyValue ? { ...model, ...patch } : model)) }
          : draft,
      ) ?? current,
    )
  }, [])

  const addModel = useCallback((providerKey: string, kind: 'image' | 'video'): void => {
    setNotice(null)
    setDrafts((current) =>
      current?.map((draft) => (draft.key === providerKey ? { ...draft, models: [...draft.models, newModelDraft(kind)] } : draft)) ?? current,
    )
  }, [])

  const removeModel = useCallback((providerKey: string, modelKeyValue: string): void => {
    setNotice(null)
    setDrafts((current) =>
      current?.map((draft) => (draft.key === providerKey ? { ...draft, models: draft.models.filter((model) => model.key !== modelKeyValue) } : draft)) ?? current,
    )
  }, [])

  const addProvider = useCallback((): void => {
    if (config === null) return
    const driver = config.drivers.find((entry) => entry.id === addDriver) ?? config.drivers[0]
    if (driver === undefined) return
    const used = new Set((drafts ?? []).map((draft) => draft.id))
    let id = driver.id
    let suffix = 2
    while (used.has(id)) {
      id = `${driver.id}-${String(suffix)}`
      suffix += 1
    }
    const view: ProviderView = { config: emptyProviderConfig(driver, id), models: [], keys: { apiKey: { configured: false, writable: true } } }
    setNotice(null)
    setDrafts((current) => [...(current ?? []), draftFromView(view)])
  }, [addDriver, config, drafts])

  const save = useCallback(async (): Promise<void> => {
    if (drafts === null || config === null) return
    const problems = validateDrafts(drafts, config.drivers, t)
    if (problems.length > 0) {
      setError(problems.join(' '))
      setNotice(null)
      return
    }
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      const next = await api.saveProviders(drafts.map(providerFromDraft), { image: defaultImage, video: defaultVideo })
      if (!mounted.current) return
      adopt(next)
      setNotice(t('settings.saved'))
    } catch (cause) {
      if (mounted.current) setError(failureMessage(t, cause))
    } finally {
      if (mounted.current) setBusy(false)
    }
  }, [adopt, api, config, defaultImage, defaultVideo, drafts, t])

  const reset = useCallback(async (): Promise<void> => {
    if (!confirmAction(t('settings.confirmReset'))) return
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      const next = await api.saveProviders([], { image: '', video: '' })
      if (!mounted.current) return
      adopt(next)
      setNotice(t('settings.resetDone'))
    } catch (cause) {
      if (mounted.current) setError(failureMessage(t, cause))
    } finally {
      if (mounted.current) setBusy(false)
    }
  }, [adopt, api, t])

  const writeKey = useCallback(
    async (draft: ProviderDraft, role: 'apiKey' | 'secretKey', value: string | null): Promise<void> => {
      setBusy(true)
      setError(null)
      setNotice(null)
      try {
        const next = await api.setProviderKey(draft.id.trim().toLowerCase(), role, value)
        if (!mounted.current) return
        adopt(next)
        setNotice(t('settings.key.saved'))
      } catch (cause) {
        if (mounted.current) setError(failureMessage(t, cause))
      } finally {
        if (mounted.current) setBusy(false)
      }
    },
    [adopt, api, t],
  )

  const runTest = useCallback(
    async (draft: ProviderDraft, live: boolean): Promise<void> => {
      setTesting(draft.id)
      setError(null)
      setNotice(null)
      try {
        const result = await api.testProvider(draft.id.trim().toLowerCase(), live)
        if (!mounted.current) return
        setTestResult({ id: draft.id, result })
        const next = await api.providers()
        if (mounted.current) adopt(next)
      } catch (cause) {
        if (mounted.current) setError(failureMessage(t, cause))
      } finally {
        if (mounted.current) setTesting(null)
      }
    },
    [adopt, api, t],
  )

  const writable = config?.writable !== false && config !== null
  const viewsById = new Map((config?.providers ?? []).map((view) => [view.config.id, view]))
  const savedIds = new Set((config?.providers ?? []).map((view) => view.config.id))
  const imageOptions: { key: string; label: string }[] = []
  const videoOptions: { key: string; label: string }[] = []
  for (const draft of drafts ?? []) {
    if (!draft.enabled) continue
    for (const model of draft.models) {
      if (model.id.trim() === '') continue
      const option = { key: modelKey(draft.id, model.id), label: `${draft.label || draft.id} · ${model.label || model.id}` }
      if (model.kind === 'image') imageOptions.push(option)
      else videoOptions.push(option)
    }
  }
  const custom = config?.custom === true
  const providerCount = drafts?.length ?? 0

  return (
    <div className="agnesSet">
      <StudioStyles />

      <header className="agnesSet__head">
        <div className="agnesSet__titleRow">
          <h2 className="agnesSet__title">{t('settings.title')}</h2>
          {config === null ? null : (
            <span className={custom ? 'agnesSet__badge agnesSet__badge--custom' : 'agnesSet__badge'}>
              {custom ? t('settings.badge.providers', { count: providerCount }) : t('settings.badge.builtinProviders')}
            </span>
          )}
        </div>
        <p className="agnesSet__intro">{t('settings.intro')}</p>
        <p className="agnesSet__hint">{t('settings.applyHint')}</p>
        {config?.writeError !== undefined ? (
          <p className="agnesSet__warn" role="status">{config.writeError}</p>
        ) : null}
      </header>

      {loadError !== null ? (
        <div className="agnesSet__error" role="alert">
          <strong>{t('settings.loadFailed')}</strong>
          <span>{loadError}</span>
        </div>
      ) : null}
      {error !== null ? (
        <div className="agnesSet__error" role="alert">
          <strong>{t('settings.invalid')}</strong>
          <span>{error}</span>
        </div>
      ) : null}
      {notice !== null ? <div className="agnesSet__notice" role="status">{notice}</div> : null}

      {drafts === null && loadError === null ? (
        <div className="agnesSet__loading" role="status">{t('settings.loading')}</div>
      ) : null}

      {drafts !== null && config !== null ? (
        <>
          <section className="agnesSet__defaults">
            <h3 className="agnesSet__groupTitle">{t('settings.defaults.title')}</h3>
            <div className="agnesSet__grid">
              <label className="agnesSet__field">
                <span className="agnesSet__label">{t('settings.defaults.image')}</span>
                <select className="agnesSet__input" value={defaultImage} disabled={!writable || busy} onChange={(event) => setDefaultImage(event.target.value)}>
                  <option value="">{t('settings.defaults.auto')}</option>
                  {imageOptions.map((option) => (
                    <option key={option.key} value={option.key}>{option.label}</option>
                  ))}
                </select>
              </label>
              <label className="agnesSet__field">
                <span className="agnesSet__label">{t('settings.defaults.video')}</span>
                <select className="agnesSet__input" value={defaultVideo} disabled={!writable || busy} onChange={(event) => setDefaultVideo(event.target.value)}>
                  <option value="">{t('settings.defaults.auto')}</option>
                  {videoOptions.map((option) => (
                    <option key={option.key} value={option.key}>{option.label}</option>
                  ))}
                </select>
              </label>
            </div>
          </section>

          {drafts.map((draft) => {
            const driver = config.drivers.find((entry) => entry.id === draft.driver)
            const saved = viewsById.get(draft.id)
            const badge = keyBadge(t, saved?.keys.apiKey)
            const secretBadge = driver?.auth.secretRoles.includes('secretKey') === true ? keyBadge(t, saved?.keys.secretKey) : undefined
            const savedAndUnchanged = savedIds.has(draft.id)
            return (
              <details className="agnesSet__provider" key={draft.key} open={providerCount <= 2}>
                <summary className="agnesSet__providerHead">
                  <span className="agnesSet__providerName">{draft.label.trim() === '' ? draft.id || t('settings.provider.unnamed') : draft.label}</span>
                  <span className="agnesSet__providerDriver">{driver?.label ?? draft.driver}</span>
                  <span className={badge.ok ? 'agnesSet__badge agnesSet__badge--key' : 'agnesSet__badge agnesSet__badge--warn'}>{badge.text}</span>
                  {secretBadge === undefined ? null : <span className={secretBadge.ok ? 'agnesSet__badge agnesSet__badge--key' : 'agnesSet__badge agnesSet__badge--warn'}>{t('settings.key.secret')} {secretBadge.text}</span>}
                  <span className="agnesSet__spacer" />
                  <label className="agnesSet__check" title={t('settings.provider.enabled')}>
                    <input
                      type="checkbox"
                      checked={draft.enabled}
                      disabled={!writable || busy}
                      onChange={(event) => patchProvider(draft.key, { enabled: event.target.checked })}
                    />
                    {t('settings.provider.enabled')}
                  </label>
                  <button type="button" className="agnesSet__mini" disabled={!writable || busy || testing !== null || !savedIds.has(draft.id.trim().toLowerCase())} onClick={() => void runTest(draft, false)}>
                    {testing === draft.id ? t('settings.testing') : t('settings.test')}
                  </button>
                  <button type="button" className="agnesSet__mini" disabled={!writable || busy || testing !== null || !savedIds.has(draft.id.trim().toLowerCase())} onClick={() => void runTest(draft, true)}>
                    {t('settings.testLive')}
                  </button>
                  <button type="button" className="agnesSet__remove" disabled={!writable || busy} aria-label={t('settings.provider.remove')} title={t('settings.provider.remove')} onClick={() => removeProvider(draft.key)}>
                    ×
                  </button>
                </summary>

                <div className="agnesSet__providerBody">
                  <div className="agnesSet__grid">
                    <label className="agnesSet__field">
                      <span className="agnesSet__label">{t('settings.provider.id')}</span>
                      <input className="agnesSet__input" value={draft.id} disabled={!writable || busy} spellCheck={false} onChange={(event) => patchProvider(draft.key, { id: event.target.value.toLowerCase() })} />
                    </label>
                    <label className="agnesSet__field">
                      <span className="agnesSet__label">{t('settings.provider.label')}</span>
                      <input className="agnesSet__input" value={draft.label} disabled={!writable || busy} placeholder={driver?.label ?? ''} onChange={(event) => patchProvider(draft.key, { label: event.target.value })} />
                    </label>
                    <label className="agnesSet__field">
                      <span className="agnesSet__label">{t('settings.provider.driver')}</span>
                      <select className="agnesSet__input" value={draft.driver} disabled={!writable || busy} onChange={(event) => patchProvider(draft.key, { driver: event.target.value })}>
                        {config.drivers.map((entry) => (
                          <option key={entry.id} value={entry.id}>{entry.label}（{entry.id}）</option>
                        ))}
                      </select>
                    </label>
                    <label className="agnesSet__field">
                      <span className="agnesSet__label">{t('settings.provider.baseUrl')}</span>
                      <input className="agnesSet__input" value={draft.baseUrl} disabled={!writable || busy} placeholder={driver?.defaultBaseUrl ?? ''} spellCheck={false} onChange={(event) => patchProvider(draft.key, { baseUrl: event.target.value })} />
                    </label>
                    <label className="agnesSet__field">
                      <span className="agnesSet__label">{t('settings.provider.timeout')}</span>
                      <input className="agnesSet__input" type="number" min={0} step={1000} value={draft.timeoutMs} disabled={!writable || busy} placeholder={String(driver?.defaultTimeoutMs ?? 0)} onChange={(event) => patchProvider(draft.key, { timeoutMs: event.target.value })} />
                    </label>
                  </div>

                  <div className="agnesSet__keyRow">
                    <label className="agnesSet__field agnesSet__field--grow">
                      <span className="agnesSet__label">{t('settings.key.apiKey')} <code>{draft.apiKeyEnv || `（${t('settings.key.auto')}）`}</code></span>
                      <input
                        className="agnesSet__input"
                        type="password"
                        autoComplete="off"
                        value={draft.keyInput}
                        disabled={!writable || busy}
                        placeholder={badge.ok ? t('settings.key.placeholderSet') : t('settings.key.placeholder')}
                        onChange={(event) => patchProvider(draft.key, { keyInput: event.target.value })}
                      />
                    </label>
                    <button type="button" className="agnesSet__mini" disabled={!writable || busy || draft.keyInput.trim() === ''} onClick={() => void writeKey(draft, 'apiKey', draft.keyInput)}>
                      {t('settings.key.save')}
                    </button>
                    <button type="button" className="agnesSet__mini" disabled={!writable || busy} onClick={() => void writeKey(draft, 'apiKey', null)}>
                      {t('settings.key.clear')}
                    </button>
                  </div>
                  <p className="agnesSet__hint">{t('settings.key.hint')}</p>

                  {driver?.auth.secretRoles.includes('secretKey') === true ? (
                    <div className="agnesSet__keyRow">
                      <label className="agnesSet__field agnesSet__field--grow">
                        <span className="agnesSet__label">{t('settings.key.secretKey')} <code>{draft.secretKeyEnv || `（${t('settings.key.auto')}）`}</code></span>
                        <input
                          className="agnesSet__input"
                          type="password"
                          autoComplete="off"
                          value={draft.secretKeyInput}
                          disabled={!writable || busy}
                          placeholder={secretBadge?.ok === true ? t('settings.key.placeholderSet') : t('settings.key.placeholder')}
                          onChange={(event) => patchProvider(draft.key, { secretKeyInput: event.target.value })}
                        />
                      </label>
                      <button type="button" className="agnesSet__mini" disabled={!writable || busy || draft.secretKeyInput.trim() === ''} onClick={() => void writeKey(draft, 'secretKey', draft.secretKeyInput)}>
                        {t('settings.key.save')}
                      </button>
                      <button type="button" className="agnesSet__mini" disabled={!writable || busy} onClick={() => void writeKey(draft, 'secretKey', null)}>
                        {t('settings.key.clear')}
                      </button>
                    </div>
                  ) : null}

                  <details className="agnesSet__advanced">
                    <summary>{t('settings.provider.advanced')}</summary>
                    <div className="agnesSet__grid">
                      <label className="agnesSet__field">
                        <span className="agnesSet__label">{t('settings.provider.authType')}</span>
                        <select className="agnesSet__input" value={draft.authType} disabled={!writable || busy} onChange={(event) => patchProvider(draft.key, { authType: event.target.value as ProviderAuthKind })}>
                          {PROVIDER_AUTH_KINDS.filter((kind) => driver?.auth.supported.includes(kind) === true || kind === 'auto').map((kind) => (
                            <option key={kind} value={kind}>{kind}</option>
                          ))}
                          {driver?.auth.supported.includes('bearer') === false && driver?.auth.supported.includes('header') === false ? null : null}
                        </select>
                      </label>
                      <label className="agnesSet__field">
                        <span className="agnesSet__label">{t('settings.provider.apiKeyEnv')}</span>
                        <input className="agnesSet__input" value={draft.apiKeyEnv} disabled={!writable || busy} placeholder={draft.apiKeyEnv === '' ? t('settings.key.auto') : ''} spellCheck={false} onChange={(event) => patchProvider(draft.key, { apiKeyEnv: event.target.value })} />
                      </label>
                      <label className="agnesSet__field">
                        <span className="agnesSet__label">{t('settings.provider.secretKeyEnv')}</span>
                        <input className="agnesSet__input" value={draft.secretKeyEnv} disabled={!writable || busy} spellCheck={false} onChange={(event) => patchProvider(draft.key, { secretKeyEnv: event.target.value })} />
                      </label>
                      <label className="agnesSet__field">
                        <span className="agnesSet__label">{t('settings.provider.headerName')}</span>
                        <input className="agnesSet__input" value={draft.headerName} disabled={!writable || busy} spellCheck={false} onChange={(event) => patchProvider(draft.key, { headerName: event.target.value })} />
                      </label>
                      <label className="agnesSet__field">
                        <span className="agnesSet__label">{t('settings.provider.headerPrefix')}</span>
                        <input className="agnesSet__input" value={draft.headerPrefix} disabled={!writable || busy} spellCheck={false} onChange={(event) => patchProvider(draft.key, { headerPrefix: event.target.value })} />
                      </label>
                      <label className="agnesSet__field">
                        <span className="agnesSet__label">{t('settings.provider.queryParam')}</span>
                        <input className="agnesSet__input" value={draft.queryParam} disabled={!writable || busy} spellCheck={false} onChange={(event) => patchProvider(draft.key, { queryParam: event.target.value })} />
                      </label>
                    </div>
                    <label className="agnesSet__field">
                      <span className="agnesSet__label">{t('settings.provider.headers')}</span>
                      <input className="agnesSet__input" value={draft.headers} disabled={!writable || busy} spellCheck={false} placeholder='{"X-Runway-Version":"2024-11-06"}' onChange={(event) => patchProvider(draft.key, { headers: event.target.value })} />
                    </label>
                    <label className="agnesSet__field">
                      <span className="agnesSet__label">{t('settings.provider.params')}</span>
                      <input className="agnesSet__input" value={draft.params} disabled={!writable || busy} spellCheck={false} placeholder='{"region":"cn-beijing"}' onChange={(event) => patchProvider(draft.key, { params: event.target.value })} />
                    </label>
                    <label className="agnesSet__check">
                      <input type="checkbox" checked={draft.allowPrivate} disabled={!writable || busy} onChange={(event) => patchProvider(draft.key, { allowPrivate: event.target.checked })} />
                      {t('settings.provider.allowPrivate')}
                    </label>
                  </details>

                  <div className="agnesSet__groupHead">
                    <h4 className="agnesSet__groupTitle">{t('settings.provider.models', { count: draft.models.length })}</h4>
                    <span className="agnesSet__spacer" />
                    <button type="button" className="agnesSet__add" disabled={!writable || busy} onClick={() => addModel(draft.key, 'image')}>+ {t('settings.addImage')}</button>
                    <button type="button" className="agnesSet__add" disabled={!writable || busy} onClick={() => addModel(draft.key, 'video')}>+ {t('settings.addVideo')}</button>
                  </div>
                  {draft.models.length === 0 ? <p className="agnesSet__empty">{t('settings.group.empty')}</p> : null}
                  {draft.models.map((model) => (
                    <ModelRow
                      key={model.key}
                      draft={model}
                      t={t}
                      disabled={!writable || busy}
                      onChange={(patch) => patchModel(draft.key, model.key, patch)}
                      onRemove={() => removeModel(draft.key, model.key)}
                    />
                  ))}
                  {savedAndUnchanged ? null : <p className="agnesSet__hint">{t('settings.provider.unsaved')}</p>}
                </div>
              </details>
            )
          })}

          {testResult !== null ? (
            <div className={testResult.result.ok ? 'agnesSet__notice' : 'agnesSet__error'} role="status">
              <strong>{t('settings.testResult', { id: testResult.id })}</strong>
              <ul className="agnesSet__checks">
                {testResult.result.checks.map((check) => (
                  <li key={check.name} className={check.ok ? 'agnesSet__checkOk' : 'agnesSet__checkFail'}>
                    {check.ok ? '✓' : '✗'} {check.name}{check.detail === undefined ? '' : `：${check.detail}`}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          <section className="agnesSet__addProvider">
            <h3 className="agnesSet__groupTitle">{t('settings.provider.add')}</h3>
            <div className="agnesSet__grid">
              <label className="agnesSet__field">
                <span className="agnesSet__label">{t('settings.provider.driver')}</span>
                <select className="agnesSet__input" value={addDriver} disabled={!writable || busy} onChange={(event) => setAddDriver(event.target.value)}>
                  {config.drivers.map((driver) => (
                    <option key={driver.id} value={driver.id}>{driver.label}（{driver.id}）</option>
                  ))}
                </select>
              </label>
              <span className="agnesSet__spacer" />
              <button type="button" className="agnesSet__save" disabled={!writable || busy || config.drivers.length === 0} onClick={addProvider}>
                + {t('settings.provider.addButton')}
              </button>
            </div>
            <p className="agnesSet__hint">{t('settings.provider.addHint')}</p>
          </section>

          <footer className="agnesSet__foot">
            <button type="button" className="agnesSet__save" disabled={!writable || busy} onClick={() => void save()}>
              {busy ? t('settings.saving') : t('settings.save')}
            </button>
            <button type="button" className="agnesSet__reset" disabled={!writable || busy} onClick={() => void reset()}>
              {t('settings.reset')}
            </button>
            <span className="agnesSet__spacer" />
            <span className="agnesSet__hint">{t('settings.resetHint')}</span>
          </footer>
        </>
      ) : null}
    </div>
  )
}

/** Re-export the built-in provider id so tests can point at it. */
export { DEFAULT_PROVIDER_ID }
