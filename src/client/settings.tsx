/**
 * The Agnes Studio settings page: the model catalog editor.
 *
 * This is the ONE configuration surface for the models the plugin offers to the
 * panel and to the `agnes_image` / `agnes_video` tools. It lives in DSH Settings
 * rather than in the studio page so configuration is not mixed with creation,
 * and it talks to the Host through the plugin's own Connection route: the Host is
 * the only half that can validate a candidate against the Config schema and
 * persist it into the active profile.
 *
 * Saving is LIVE. The Host's `models` config field is volatile, so DSH commits
 * the new catalog into the running plugin without a restart: in-flight
 * generations keep running and the tools are re-registered with the new model
 * ids. The page therefore promises "takes effect immediately", which is true.
 *
 * Drafting rules:
 * - every field is held as the TEXT the user typed (comma lists, numeric text),
 *   so typing a separator never re-serializes the field under the cursor;
 * - conversion to the wire shape happens once, on Save, with a client-side
 *   check that produces one readable error list instead of a failed round-trip;
 * - the Host remains the authority: it validates the semantic catalog again and
 *   returns its exact message when something is wrong.
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import type { ClientApi } from './api.js'
import { ActionError } from './api.js'
import type { ClientLocaleLike } from './contracts.js'
import type { Translate } from './text.js'
import { StudioStyles } from './styles.js'
import { BUILTIN_MODELS, type MediaKind, type ModelConfig, type ModelsConfig, type ModelSpec } from '../types.js'

/** Props the settings section receives; the page owns its own data. */
export interface AgnesSettingsPageProps {
  api: ClientApi
  t: Translate
  /** Optional so tests can render the page without the locale service. */
  locale?: ClientLocaleLike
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

/** One editable row, with list fields kept as raw text. */
interface ModelDraft {
  /** Stable React key; never derived from the id being edited. */
  key: string
  id: string
  kind: MediaKind
  label: string
  note: string
  sizes: string
  ratios: string
  modes: string
  seconds: string
  maxImages: string
  supportsVideoReference: boolean
  supportsAudioReference: boolean
}

let draftSeq = 0
function nextKey(): string {
  draftSeq += 1
  return `d${String(draftSeq)}`
}

/** Convert one stored spec into an editable draft. */
function draftFromSpec(spec: ModelSpec): ModelDraft {
  return {
    key: nextKey(),
    id: spec.id,
    kind: spec.kind,
    label: spec.label,
    note: spec.note,
    sizes: spec.sizes.join(', '),
    ratios: spec.ratios.join(', '),
    modes: spec.modes.join(', '),
    seconds: spec.seconds.join(', '),
    maxImages: String(spec.maxImages),
    supportsVideoReference: spec.supportsVideoReference,
    supportsAudioReference: spec.supportsAudioReference,
  }
}

/** A fresh row for one capability, pre-filled with the shipped defaults. */
function newDraft(kind: MediaKind): ModelDraft {
  const shipped = BUILTIN_MODELS.find((model) => model.kind === kind)
  return draftFromSpec({
    ...(shipped ?? {
      id: kind === 'image' ? 'my-image-model' : 'my-video-model',
      kind,
      label: '',
      note: '',
      sizes: [],
      ratios: [],
      modes: [],
      seconds: [],
      maxImages: 8,
      supportsVideoReference: false,
      supportsAudioReference: false,
    }),
    id: '',
    label: '',
    note: '',
  })
}

/** Split a comma/space/newline separated list, dropping blanks. */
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

/** Draft → wire model. Assumes {@link validateDrafts} passed. */
function modelFromDraft(draft: ModelDraft): ModelConfig {
  // An emptied number field means "keep the default", not "zero references":
  // zero would silently forbid every reference image on a model the user did
  // not intend to restrict.
  const maxImages = draft.maxImages.trim() === '' ? 8 : Number(draft.maxImages)
  return {
    id: draft.id.trim(),
    kind: draft.kind,
    label: draft.label.trim(),
    note: draft.note.trim(),
    sizes: splitList(draft.sizes),
    ratios: splitList(draft.ratios),
    modes: draft.kind === 'video' ? splitList(draft.modes) : [],
    seconds: draft.kind === 'video' ? splitSeconds(draft.seconds) : [],
    maxImages: Number.isInteger(maxImages) ? Math.min(12, Math.max(0, maxImages)) : 8,
    supportsVideoReference: draft.kind === 'video' && draft.supportsVideoReference,
    supportsAudioReference: draft.kind === 'video' && draft.supportsAudioReference,
  }
}

/** Client-side validation; the Host validates again and is authoritative. */
function validateDrafts(drafts: readonly ModelDraft[], t: Translate): string[] {
  const errors: string[] = []
  const seen = new Set<string>()
  for (const [index, draft] of drafts.entries()) {
    const id = draft.id.trim()
    const row = id === '' ? t('settings.row', { index: index + 1 }) : id
    if (id === '') errors.push(t('settings.error.id', { row }))
    else if (seen.has(id)) errors.push(t('settings.error.duplicate', { id }))
    else seen.add(id)
    if (splitList(draft.sizes).length === 0) errors.push(t('settings.error.sizes', { row }))
    if (splitList(draft.ratios).length === 0) errors.push(t('settings.error.ratios', { row }))
    if (draft.kind === 'video') {
      if (splitList(draft.modes).length === 0) errors.push(t('settings.error.modes', { row }))
      if (splitSeconds(draft.seconds).length === 0) errors.push(t('settings.error.seconds', { row }))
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

/** Confirm a destructive reset without assuming `window.confirm` exists. */
function confirmReset(t: Translate): boolean {
  try {
    return globalThis.confirm(t('settings.confirmReset'))
  } catch {
    return false
  }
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

/** One editable model card. */
function ModelCard(props: {
  readonly draft: ModelDraft
  readonly t: Translate
  readonly disabled: boolean
  readonly onChange: (key: string, patch: Partial<ModelDraft>) => void
  readonly onRemove: (key: string) => void
}): JSX.Element {
  const { draft, t, disabled, onChange, onRemove } = props
  const patch = (changes: Partial<ModelDraft>): void => onChange(draft.key, changes)
  return (
    <article className="agnesSet__card">
      <div className="agnesSet__cardHead">
        <span className={`agnesSet__kind agnesSet__kind--${draft.kind}`}>{draft.kind === 'image' ? t('settings.kind.image') : t('settings.kind.video')}</span>
        <label className="agnesSet__field agnesSet__field--grow">
          <span className="agnesSet__label">{t('settings.field.id')}</span>
          <input
            className="agnesSet__input"
            value={draft.id}
            disabled={disabled}
            spellCheck={false}
            placeholder={draft.kind === 'image' ? 'agnes-image-2.5-flash' : 'agnes-video-2.5'}
            onChange={(event) => patch({ id: event.target.value })}
          />
        </label>
        <button
          type="button"
          className="agnesSet__remove"
          disabled={disabled}
          aria-label={t('settings.remove')}
          title={t('settings.remove')}
          onClick={() => onRemove(draft.key)}
        >
          ×
        </button>
      </div>

      <div className="agnesSet__grid">
        <label className="agnesSet__field">
          <span className="agnesSet__label">{t('settings.field.label')}</span>
          <input
            className="agnesSet__input"
            value={draft.label}
            disabled={disabled}
            placeholder={draft.id}
            onChange={(event) => patch({ label: event.target.value })}
          />
        </label>
        <label className="agnesSet__field">
          <span className="agnesSet__label">{t('settings.field.maxImages')}</span>
          <input
            className="agnesSet__input"
            type="number"
            min={0}
            max={12}
            value={draft.maxImages}
            disabled={disabled}
            onChange={(event) => patch({ maxImages: event.target.value })}
          />
        </label>
      </div>

      <label className="agnesSet__field">
        <span className="agnesSet__label">{t('settings.field.note')}</span>
        <input
          className="agnesSet__input"
          value={draft.note}
          disabled={disabled}
          onChange={(event) => patch({ note: event.target.value })}
        />
      </label>

      <div className="agnesSet__grid">
        <label className="agnesSet__field">
          <span className="agnesSet__label">{t('settings.field.sizes')}</span>
          <input
            className="agnesSet__input"
            value={draft.sizes}
            disabled={disabled}
            placeholder="1K, 2K, 4K"
            onChange={(event) => patch({ sizes: event.target.value })}
          />
        </label>
        <label className="agnesSet__field">
          <span className="agnesSet__label">{t('settings.field.ratios')}</span>
          <input
            className="agnesSet__input"
            value={draft.ratios}
            disabled={disabled}
            placeholder="1:1, 16:9, 9:16"
            onChange={(event) => patch({ ratios: event.target.value })}
          />
        </label>
      </div>

      {draft.kind === 'video' ? (
        <>
          <div className="agnesSet__grid">
            <label className="agnesSet__field">
              <span className="agnesSet__label">{t('settings.field.modes')}</span>
              <input
                className="agnesSet__input"
                value={draft.modes}
                disabled={disabled}
                placeholder="text, keyframe, reference"
                onChange={(event) => patch({ modes: event.target.value })}
              />
            </label>
            <label className="agnesSet__field">
              <span className="agnesSet__label">{t('settings.field.seconds')}</span>
              <input
                className="agnesSet__input"
                value={draft.seconds}
                disabled={disabled}
                placeholder="4, 5, 6, 8"
                onChange={(event) => patch({ seconds: event.target.value })}
              />
            </label>
          </div>
          <div className="agnesSet__toggles">
            <label className="agnesSet__check">
              <input
                type="checkbox"
                checked={draft.supportsVideoReference}
                disabled={disabled}
                onChange={(event) => patch({ supportsVideoReference: event.target.checked })}
              />
              {t('settings.field.videoRef')}
            </label>
            <label className="agnesSet__check">
              <input
                type="checkbox"
                checked={draft.supportsAudioReference}
                disabled={disabled}
                onChange={(event) => patch({ supportsAudioReference: event.target.checked })}
              />
              {t('settings.field.audioRef')}
            </label>
          </div>
        </>
      ) : (
        <span className="agnesSet__hint">{t('settings.imageNoRefs')}</span>
      )}
    </article>
  )
}

/** The settings section page. */
export function AgnesSettingsPage({ api, t, locale }: AgnesSettingsPageProps): JSX.Element {
  useLocaleRevision(locale)
  const [config, setConfig] = useState<ModelsConfig | null>(null)
  const [drafts, setDrafts] = useState<ModelDraft[] | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const mounted = useRef(true)

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  const adopt = useCallback((next: ModelsConfig): void => {
    setConfig(next)
    setDrafts(next.models.map(draftFromSpec))
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    api
      .models(controller.signal)
      .then((next) => {
        if (mounted.current) adopt(next)
      })
      .catch((cause: unknown) => {
        if (mounted.current && !controller.signal.aborted) setLoadError(failureMessage(t, cause))
      })
    return () => controller.abort()
  }, [api, adopt, t])

  const patch = useCallback((key: string, changes: Partial<ModelDraft>): void => {
    setNotice(null)
    setDrafts((current) => current?.map((draft) => (draft.key === key ? { ...draft, ...changes } : draft)) ?? current)
  }, [])

  const remove = useCallback((key: string): void => {
    setNotice(null)
    setDrafts((current) => current?.filter((draft) => draft.key !== key) ?? current)
  }, [])

  const add = useCallback((kind: MediaKind): void => {
    setNotice(null)
    setDrafts((current) => [...(current ?? []), newDraft(kind)])
  }, [])

  const save = useCallback(async (): Promise<void> => {
    if (drafts === null) return
    const problems = validateDrafts(drafts, t)
    if (problems.length > 0) {
      setError(problems.join(' '))
      setNotice(null)
      return
    }
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      const next = await api.saveModels(drafts.map(modelFromDraft))
      if (!mounted.current) return
      adopt(next)
      setNotice(t('settings.saved'))
    } catch (cause) {
      if (mounted.current) setError(failureMessage(t, cause))
    } finally {
      if (mounted.current) setBusy(false)
    }
  }, [adopt, api, drafts, t])

  const reset = useCallback(async (): Promise<void> => {
    if (!confirmReset(t)) return
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      const next = await api.saveModels(null)
      if (!mounted.current) return
      adopt(next)
      setNotice(t('settings.resetDone'))
    } catch (cause) {
      if (mounted.current) setError(failureMessage(t, cause))
    } finally {
      if (mounted.current) setBusy(false)
    }
  }, [adopt, api, t])

  const writable = config?.writable !== false && config !== null
  // Saving zero rows is the documented "use the built-in catalog" sentinel; the
  // footer hint says so instead of letting an empty list look like a mistake.
  const imageDrafts = drafts?.filter((draft) => draft.kind === 'image') ?? []
  const videoDrafts = drafts?.filter((draft) => draft.kind === 'video') ?? []
  const count = drafts?.length ?? 0

  return (
    <div className="agnesSet">
      <StudioStyles />

      <header className="agnesSet__head">
        <div className="agnesSet__titleRow">
          <h2 className="agnesSet__title">{t('settings.title')}</h2>
          {config === null ? null : (
            <span className={config.custom ? 'agnesSet__badge agnesSet__badge--custom' : 'agnesSet__badge'}>
              {config.custom ? t('settings.badge.custom', { count }) : t('settings.badge.builtin')}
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

      {drafts !== null ? (
        <>
          <section className="agnesSet__group">
            <div className="agnesSet__groupHead">
              <h3 className="agnesSet__groupTitle">{t('settings.group.image')}</h3>
              <span className="agnesSet__count">{t('settings.group.count', { count: imageDrafts.length })}</span>
              <span className="agnesSet__spacer" />
              <button type="button" className="agnesSet__add" disabled={!writable || busy} onClick={() => add('image')}>
                + {t('settings.addImage')}
              </button>
            </div>
            {imageDrafts.length === 0 ? <p className="agnesSet__empty">{t('settings.group.empty')}</p> : null}
            {imageDrafts.map((draft) => (
              <ModelCard key={draft.key} draft={draft} t={t} disabled={!writable || busy} onChange={patch} onRemove={remove} />
            ))}
          </section>

          <section className="agnesSet__group">
            <div className="agnesSet__groupHead">
              <h3 className="agnesSet__groupTitle">{t('settings.group.video')}</h3>
              <span className="agnesSet__count">{t('settings.group.count', { count: videoDrafts.length })}</span>
              <span className="agnesSet__spacer" />
              <button type="button" className="agnesSet__add" disabled={!writable || busy} onClick={() => add('video')}>
                + {t('settings.addVideo')}
              </button>
            </div>
            {videoDrafts.length === 0 ? <p className="agnesSet__empty">{t('settings.group.empty')}</p> : null}
            {videoDrafts.map((draft) => (
              <ModelCard key={draft.key} draft={draft} t={t} disabled={!writable || busy} onChange={patch} onRemove={remove} />
            ))}
          </section>

          <footer className="agnesSet__foot">
            <button type="button" className="agnesSet__save" disabled={!writable || busy} onClick={() => void save()}>
              {busy ? t('settings.saving') : t('settings.save')}
            </button>
            <button type="button" className="agnesSet__reset" disabled={!writable || busy} onClick={() => void reset()}>
              {t('settings.reset')}
            </button>
            <span className="agnesSet__spacer" />
            <span className="agnesSet__hint">{t('settings.resetHint', { count: BUILTIN_MODELS.length })}</span>
          </footer>
        </>
      ) : null}
    </div>
  )
}
