/**
 * The Agnes Studio panel: a composer on the left, the result gallery on the right.
 *
 * State rules: the Host owns the generations and the configuration; this page
 * holds only view state (which capability tab, the form draft, the in-flight
 * flag, the error line, the gallery filter). Every generation is a Host call and
 * the returned state replaces the local one, so two windows on the same panel
 * converge instead of fighting over local copies.
 *
 * Four decisions worth knowing:
 * 1. **The parameter controls are derived from the model table, not hard-coded.**
 *    Picking the Flash video model narrows the resolution list to 720P, because
 *    the table says so and the Host would refuse anything else. The UI can
 *    therefore never offer a value the API rejects. The selected model's own
 *    `note` is shown beneath the controls so the narrowing is explained rather
 *    than surprising.
 * 2. **The submit is disabled while a request runs.** Image generation takes
 *    tens of seconds and video takes minutes; a double submit would silently
 *    double the cost and the queue depth.
 * 3. **A failure is shown in place with its retry affordance.** The Host marks a
 *    queue-full or a timeout as retryable, so the panel offers "retry" instead of
 *    making the user retype the prompt.
 * 4. **Option sets pick their own control shape.** Two to four mutually
 *    exclusive values become a segmented control; larger sets become chips. A
 *    `<select>` hides every alternative behind a popup, which is the wrong shape
 *    for a 4-way resolution choice whose whole point is that the choices differ.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type {
  JSX,
  KeyboardEvent as ReactKeyboardEvent,
  MouseEvent as ReactMouseEvent,
  PointerEvent as ReactPointerEvent,
  ReactNode,
  WheelEvent as ReactWheelEvent,
} from 'react'
import type { ClientApi } from './api.js'
import { ActionError } from './api.js'
import type { ClientLocaleLike, SidebarEntryProps } from './contracts.js'
import { StudioStyles } from './styles.js'
import type { Translate } from './text.js'
import {
  BUILTIN_MODELS,
  IMAGE_DIMENSIONS as IMAGE_DIMENSIONS_REF,
  IMAGE_RATIOS,
  IMAGE_SIZES,
  LIMITS,
  VIDEO_MODES,
  VIDEO_RATIOS,
  VIDEO_SECONDS,
  VIDEO_SIZES,
  VIDEO_DIMENSIONS as VIDEO_DIMENSIONS_REF,
  defaultModelFor,
  modelsFor,
  preferredOption,
  preferredSeconds,
  type Generation,
  type GenerationAsset,
  type GenerationRequest,
  type ImageRatio,
  type ImageSize,
  type MediaKind,
  type MediaReference,
  type ModelSpec,
  type RunningJob,
  type StudioState,
  type VideoMode,
  type VideoRatio,
  type VideoSeconds,
  type VideoSize,
} from '../types.js'

/** Keys this file translates; mirrored in `text.ts`. */
// nav, title, subtitle, tab.image, tab.video, config.title, config.body,
// config.source.credential, config.source.environment, config.source.none,
// config.models, status.ready, status.notConfigured, status.loading,
// status.source.credential, status.source.environment, status.source.none,
// status.models, form.prompt, form.promptPlaceholder, form.model, form.size,
// form.ratio, form.mode, form.seconds, form.seed, form.seedPlaceholder,
// form.references, form.referencePlaceholder, form.addReference,
// form.removeReference, form.firstFrame, form.lastFrame, form.submitImage,
// form.submitVideo, form.needPrompt, form.needKeyframe, form.needReference,
// form.examples, example.image.1, example.image.2, example.image.3,
// example.video.1, example.video.2, example.video.3,
// mode.text, mode.keyframe, mode.reference, status.generatingImage,
// status.generatingVideo, status.failed, gallery.title, gallery.count,
// gallery.empty, gallery.emptyHint, gallery.emptyFiltered,
// gallery.emptyFilteredHint, gallery.all, gallery.images, gallery.videos,
// gallery.delete, gallery.select, gallery.selectDone, gallery.selectHint,
// gallery.selected, gallery.selectAll, gallery.selectNone, gallery.removeSelected,
// gallery.cancelSelect, gallery.confirmRemoveSelected, gallery.pick,
// gallery.pickStack, gallery.pickStackCount, gallery.confirmDelete,
// gallery.retry, gallery.download, gallery.open, gallery.viewer, gallery.close,
// gallery.zoomIn, gallery.zoomOut, gallery.resetZoom, gallery.hint,
// gallery.hintNav, gallery.prev, gallery.next, gallery.position,
// gallery.took, gallery.loading, gallery.loadFailed, error.retryable,
// error.not-configured, error.queue-full, error.timeout, error.unauthorized,
// error.rate-limited, error.cancelled, error.unknown, action.dismiss,
// action.refresh, action.cancel, action.confirm, hint.dimensions, hint.videoSlow,
// hint.key

/** Props the `main` slot passes through; the page owns its own data. */
export interface StudioPageProps {
  api: ClientApi
  locale: ClientLocaleLike
  t: Translate
}

/** Which capability tab is open. */
type Tab = MediaKind
/** Which records the gallery shows. */
type Filter = 'all' | 'image' | 'video'

/** The stable select/submit value of one model: qualified key when available. */
function modelOption(model: ModelSpec): string {
  return model.key ?? model.id
}

/** Find a model by its qualified key, falling back to a raw id for old records. */
function modelByOption(models: readonly ModelSpec[], option: string): ModelSpec | undefined {
  return models.find((model) => modelOption(model) === option) ?? models.find((model) => model.id === option)
}

/** The picker label: provider name first when the catalog spans several. */
function modelLabel(model: ModelSpec): string {
  return model.providerLabel === undefined || model.providerLabel === '' ? model.label : `${model.providerLabel} · ${model.label}`
}

/** The image form draft. */
interface ImageDraft {
  prompt: string
  model: string
  size: ImageSize
  ratio: ImageRatio
  references: string[]
}

/** The video form draft. */
interface VideoDraft {
  prompt: string
  model: string
  mode: VideoMode
  size: VideoSize
  ratio: VideoRatio
  seconds: VideoSeconds
  seed: string
  firstFrame: string
  lastFrame: string
  references: string[]
}

/**
 * The default image draft: the first configured image model and its defaults.
 *
 * The catalog is passed in rather than imported: models are configurable, and
 * the draft must start on a model that actually exists. The shipped catalog is
 * the fast-paint default before the Host's first state answer arrives.
 */
function initialImageDraft(models: readonly ModelSpec[] = BUILTIN_MODELS): ImageDraft {
  const model = defaultModelFor(models, 'image')
  return {
    prompt: '',
    model: model === undefined ? '' : modelOption(model),
    size: preferredOption(model?.sizes ?? [], ['1K']),
    ratio: preferredOption(model?.ratios ?? [], ['1:1']),
    references: [],
  }
}

/** The default video draft: the first configured video model and its defaults. */
function initialVideoDraft(models: readonly ModelSpec[] = BUILTIN_MODELS): VideoDraft {
  const model = defaultModelFor(models, 'video')
  return {
    prompt: '',
    model: model === undefined ? '' : modelOption(model),
    mode: preferredOption(model?.modes ?? [], ['text']),
    size: preferredOption(model?.sizes ?? [], ['720P']),
    ratio: preferredOption(model?.ratios ?? [], ['16:9']),
    seconds: preferredSeconds(model?.seconds ?? [], [5]),
    seed: '',
    firstFrame: '',
    lastFrame: '',
    references: [],
  }
}

/**
 * Where the collapsed-composer preference lives.
 *
 * A browser-local view preference, not plugin data: it must survive closing the
 * panel but has no business being a Host setting. Every access is guarded,
 * because a private-mode or quota-denied store throws on read and write.
 */
const COMPOSER_COLLAPSED_KEY = 'agnes-studio.composer-collapsed'

/**
 * The browser's local storage, when this runtime has one.
 *
 * `globalThis.localStorage` is not present on every host (and is absent in the
 * jsdom test environment); the `window` property is the fallback that exists
 * wherever the panel actually runs. A store-less environment simply keeps the
 * preference in memory for the session.
 */
function localStorageSafe(): Storage | undefined {
  try {
    const direct = (globalThis as { localStorage?: Storage }).localStorage
    if (direct !== undefined) return direct
    return (globalThis as { window?: { localStorage?: Storage } }).window?.localStorage
  } catch {
    return undefined
  }
}

/** Last value written, for a runtime whose storage is unavailable or throws. */
let memoryCollapsed: boolean | undefined

/** Read the persisted preference, exported so tests can reset it. */
export function readComposerCollapsed(): boolean {
  try {
    const stored = localStorageSafe()?.getItem(COMPOSER_COLLAPSED_KEY)
    if (stored !== undefined) return stored === '1'
  } catch {
    // Fall through to the in-memory value.
  }
  // A host without local storage (or with a denied one) still remembers the
  // choice for this page session instead of snapping back on every remount.
  return memoryCollapsed === true
}

/** Persist the preference; exported so tests can reset the module-level value. */
export function writeComposerCollapsed(collapsed: boolean): void {
  memoryCollapsed = collapsed
  try {
    localStorageSafe()?.setItem(COMPOSER_COLLAPSED_KEY, collapsed ? '1' : '0')
  } catch {
    // A preference that cannot persist still works for this session.
  }
}

/**
 * Localized label for one generation mode.
 *
 * Modes are usually the three shipped ones, but a configured model may declare
 * a custom mode. `t` falls back to the raw key (`mode.custom`), which would leak
 * a key into the UI; showing the literal mode name is the honest fallback.
 */
function modeLabel(t: Translate, mode: string): string {
  const key = `mode.${mode}`
  const label = t(key)
  return label === key ? mode : label
}

/**
 * Force a re-render when the GUI locale changes.
 *
 * The dictionary binding `t` reads the ACTIVE locale on each call, but React
 * has no reason to re-render the page when the user switches language. This
 * subscribes to the locale service's revision so the same mounted panel
 * re-projects its copy instead of keeping the language it opened with.
 */
function useLocaleRevision(locale: ClientLocaleLike | undefined): number {
  const [revision, setRevision] = useState(() => locale?.getSnapshot().revision ?? 0)
  useEffect(() => {
    if (locale === undefined) return
    const update = (): void => setRevision(locale.getSnapshot().revision)
    update()
    return locale.subscribe(update)
  }, [locale])
  return revision
}

/** Read one flattened parameter, when it is a plain string. */
function paramString(generation: Generation, key: string): string | undefined {
  const value = generation.params[key]
  return typeof value === 'string' && value !== '' ? value : undefined
}

/** Pick a value from a fixed option table, falling back for older records. */
function pickOption<T extends string>(options: readonly T[], value: string | undefined, fallback: T): T {
  return value !== undefined && (options as readonly string[]).includes(value) ? (value as T) : fallback
}

/** The reference URLs a stored request still carries in the editable URL form. */
function referenceUrlsFrom(request: GenerationRequest | undefined): string[] {
  if (request === undefined) return []
  const urls: string[] = []
  for (const reference of request.references) {
    // A stored-generation reference IS the result being edited; it is shown as
    // the editor's source chip and never as an editable URL. Copying it into the
    // text list would turn the artifact link into a string the user cannot open.
    if (reference.kind === 'image' && typeof reference.url === 'string' && reference.url !== '') urls.push(reference.url)
  }
  return urls
}

/**
 * Rebuild the image form from a stored result.
 *
 * The record's exact request is preferred: `params` is a flattened display
 * summary, so rebuilding from it would silently drop the reference URLs. A
 * record written before `request` existed still gets its prompt, model, size
 * and ratio, which is what the user can reasonably re-adjust.
 */
function imageDraftFrom(generation: Generation, models: readonly ModelSpec[] = BUILTIN_MODELS): ImageDraft {
  const request = generation.request?.kind === 'image' ? generation.request : undefined
  const imageModels = modelsFor(models, 'image')
  const fallback = imageModels[0]
  const known = imageModels.find((spec) => spec.id === generation.model && (generation.provider === undefined || spec.providerId === generation.provider))
  const spec = imageModels.find((entry) => entry.id === (request?.model ?? generation.model)) ?? known ?? fallback
  return {
    prompt: request?.prompt ?? generation.prompt,
    model: spec === undefined ? (request?.model ?? generation.model) : modelOption(spec),
    size: request?.size ?? pickOption(spec?.sizes ?? [], paramString(generation, 'size'), preferredOption(spec?.sizes ?? [], ['1K'])),
    ratio: request?.ratio ?? pickOption(spec?.ratios ?? [], paramString(generation, 'ratio'), preferredOption(spec?.ratios ?? [], ['1:1'])),
    references: referenceUrlsFrom(request),
  }
}

/** Rebuild the video form from a stored result; same rules as the image form. */
function videoDraftFrom(generation: Generation, models: readonly ModelSpec[] = BUILTIN_MODELS): VideoDraft {
  const request = generation.request?.kind === 'video' ? generation.request : undefined
  const videoModels = modelsFor(models, 'video')
  const fallback = videoModels[0]
  const known = videoModels.find((spec) => spec.id === generation.model && (generation.provider === undefined || spec.providerId === generation.provider))
  const spec = (request === undefined ? undefined : videoModels.find((entry) => entry.id === request.model)) ?? known ?? fallback
  const model = spec === undefined ? (request?.model ?? generation.model) : modelOption(spec)
  const storedSeconds = Number(paramString(generation, 'seconds'))
  const seconds = request?.seconds
    ?? (spec?.seconds.includes(storedSeconds) === true ? storedSeconds : (spec?.seconds[0] ?? 5))
  const storedSeed = generation.params['seed']
  const seed = request?.seed ?? (typeof storedSeed === 'number' ? storedSeed : undefined)
  return {
    prompt: request?.prompt ?? generation.prompt,
    model,
    mode: request?.mode ?? pickOption(spec?.modes ?? [], paramString(generation, 'mode'), preferredOption(spec?.modes ?? [], ['text'])),
    size: request?.size ?? pickOption(spec?.sizes ?? [], paramString(generation, 'size'), preferredOption(spec?.sizes ?? [], ['720P'])),
    ratio: request?.ratio ?? pickOption(spec?.ratios ?? [], paramString(generation, 'ratio'), preferredOption(spec?.ratios ?? [], ['16:9'])),
    seconds,
    seed: seed === undefined ? '' : String(seed),
    firstFrame: request?.firstFrame ?? '',
    lastFrame: request?.lastFrame ?? '',
    references: referenceUrlsFrom(request),
  }
}

// ---------------------------------------------------------------------------
// Icons
//
// Inline strokes rather than an icon dependency: the browser bundle's module
// envelope can only resolve `react`, so a package import would break loading.
// Every icon is 1.7px stroke at 24 viewBox so the set looks drawn by one hand.
// ---------------------------------------------------------------------------

/** A stroke-icon wrapper; `size` is the rendered square in px. */
function Glyph({ size = 16, children }: { readonly size?: number; readonly children: ReactNode }): JSX.Element {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {children}
    </svg>
  )
}

/** The sidebar entry icon: a frame with a spark and film perforations. */
export function SidebarGlyph({ size = 'md' }: SidebarEntryProps): JSX.Element {
  const dimension = size === 'sm' ? 18 : 20
  return (
    <svg
      width={dimension}
      height={dimension}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <rect x="3" y="4.5" width="18" height="13" rx="2.5" />
      <path d="M4.5 14.5 L9 10 L12 13 L14.5 10.5 L19.5 14.5" />
      <circle cx="15.5" cy="8" r="1.4" fill="currentColor" stroke="none" />
      <path d="M7 20.5 h2 M11 20.5 h2 M15 20.5 h2" />
    </svg>
  )
}

/** The panel's own mark: a four-point spark inside a rounded frame. */
function BrandGlyph(): JSX.Element {
  return (
    <Glyph size={19}>
      <path d="M12 3.2 13.7 8.3 18.8 10 13.7 11.7 12 16.8 10.3 11.7 5.2 10 10.3 8.3Z" fill="currentColor" stroke="none" />
      <path d="M18.4 15.2 19.2 17.4 21.4 18.2 19.2 19 18.4 21.2 17.6 19 15.4 18.2 17.6 17.4Z" fill="currentColor" stroke="none" opacity="0.72" />
    </Glyph>
  )
}

const IconImage = (): JSX.Element => (
  <Glyph size={14}>
    <rect x="3" y="4.5" width="18" height="15" rx="2.5" />
    <path d="M4.5 15.5 9 11l3 3 2.5-2.5 5 4.5" />
    <circle cx="15.5" cy="8.5" r="1.3" />
  </Glyph>
)

const IconVideo = (): JSX.Element => (
  <Glyph size={14}>
    <rect x="2.5" y="5.5" width="13" height="13" rx="2.5" />
    <path d="M15.5 10.4 21 7.4v9.2l-5.5-3" />
  </Glyph>
)

const IconChevron = (): JSX.Element => (
  <Glyph size={13}>
    <path d="m6 9.5 6 6 6-6" />
  </Glyph>
)

const IconPlus = (): JSX.Element => (
  <Glyph size={12}>
    <path d="M12 5v14M5 12h14" />
  </Glyph>
)

const IconTrash = (): JSX.Element => (
  <Glyph size={14}>
    <path d="M4 7h16M9.5 7V4.8h5V7M6.5 7l.8 12.2h9.4L17.5 7" />
    <path d="M10.5 10.8v5.4M13.5 10.8v5.4" />
  </Glyph>
)

const IconDownload = (): JSX.Element => (
  <Glyph size={14}>
    <path d="M12 3.8v10.4M8 10.4 12 14.4l4-4" />
    <path d="M4.5 16.5v2.2a1.5 1.5 0 0 0 1.5 1.5h12a1.5 1.5 0 0 0 1.5-1.5v-2.2" />
  </Glyph>
)

const IconClose = (): JSX.Element => (
  <Glyph size={15}>
    <path d="M6 6l12 12M18 6 6 18" />
  </Glyph>
)

/** The tick in a selected card's checkbox. */
const IconCheck = (): JSX.Element => (
  <Glyph size={13}>
    <path d="M5 12.5 9.6 17 19 6.8" />
  </Glyph>
)

const IconExpand = (): JSX.Element => (
  <Glyph size={13}>
    <path d="M9.5 4.5H4.5v5M14.5 4.5h5v5M9.5 19.5H4.5v-5M14.5 19.5h5v-5" />
  </Glyph>
)

const IconZoomIn = (): JSX.Element => (
  <Glyph size={15}>
    <circle cx="10.5" cy="10.5" r="6.5" />
    <path d="M7.4 10.5h6.2M10.5 7.4v6.2M16.2 16.2 21 21" />
  </Glyph>
)

const IconZoomOut = (): JSX.Element => (
  <Glyph size={15}>
    <circle cx="10.5" cy="10.5" r="6.5" />
    <path d="M7.4 10.5h6.2M16.2 16.2 21 21" />
  </Glyph>
)

const IconReset = (): JSX.Element => (
  <Glyph size={15}>
    <path d="M4 9.5h5V4.5" />
    <path d="M4.6 9.2a8 8 0 1 1-1.1 5.3" />
  </Glyph>
)

const IconAlert = (): JSX.Element => (
  <Glyph size={15}>
    <path d="M12 4.2 21 19.4H3Z" />
    <path d="M12 9.6v4.2M12 16.6v.1" />
  </Glyph>
)

const IconInfo = (): JSX.Element => (
  <Glyph size={15}>
    <circle cx="12" cy="12" r="8.4" />
    <path d="M12 11v5.4M12 7.9v.1" />
  </Glyph>
)

const IconSpark = (): JSX.Element => (
  <Glyph size={14}>
    <path d="M12 3.6 13.8 8.9 19.1 10.7 13.8 12.5 12 17.8 10.2 12.5 4.9 10.7 10.2 8.9Z" />
    <path d="M18.2 15.6l.7 1.9 1.9.7-1.9.7-.7 1.9-.7-1.9-1.9-.7 1.9-.7Z" />
  </Glyph>
)

const IconArrowLeft = (): JSX.Element => (
  <Glyph size={17}>
    <path d="M14.5 5.5 8 12l6.5 6.5" />
  </Glyph>
)

const IconArrowRight = (): JSX.Element => (
  <Glyph size={17}>
    <path d="M9.5 5.5 16 12l-6.5 6.5" />
  </Glyph>
)

const IconLoop = (): JSX.Element => (
  <Glyph>
    <path d="M4 12a8 8 0 0 1 13.7-5.6L20 8.6" />
    <path d="M20 4.6v4h-4" />
    <path d="M20 12a8 8 0 0 1-13.7 5.6L4 15.4" />
    <path d="M4 19.4v-4h4" />
  </Glyph>
)

const IconCollapse = (): JSX.Element => (
  <Glyph>
    <path d="M9 4v5H4" />
    <path d="M15 20v-5h5" />
    <path d="M20 9h-5V4" />
    <path d="M4 15h5v5" />
  </Glyph>
)

const IconLayers = (): JSX.Element => (
  <Glyph>
    <path d="M12 3.4 3.2 8.1l8.8 4.7 8.8-4.7-8.8-4.7Z" />
    <path d="M3.2 12.6 12 17.3l8.8-4.7" />
    <path d="M3.2 16.9 12 21.6l8.8-4.7" />
  </Glyph>
)

/** A two-finger horizontal swipe, the gesture that flips the pile. */
const IconSwipe = (): JSX.Element => (
  <Glyph size={12}>
    <path d="M4 8.5 7.5 12 4 15.5" />
    <path d="M20 8.5 16.5 12 20 15.5" />
    <path d="M10 12h4" />
  </Glyph>
)

const IconFrame = (): JSX.Element => (
  <Glyph size={20}>
    <rect x="3" y="4.5" width="18" height="15" rx="2.5" />
    <path d="M4.5 15.5 9 11l3 3 2.5-2.5 5 4.5" />
    <circle cx="15.5" cy="8.5" r="1.3" />
  </Glyph>
)

// ---------------------------------------------------------------------------
// Text helpers
// ---------------------------------------------------------------------------

/** Read one message for a Host failure code, falling back to the raw message. */
function messageFor(t: Translate, error: unknown): string {
  if (error instanceof ActionError) {
    const key = `error.${error.code.replace('agnes-studio/', '')}`
    const translated = t(key)
    // `t` returns the key itself when the dictionary lacks it; the Host message
    // is then more useful than a bare key.
    return translated === key ? error.message : translated
  }
  if (error instanceof Error) return error.message
  return t('error.unknown')
}

/** Whether a failure should offer a retry. */
function isRetryable(error: unknown): boolean {
  if (error instanceof ActionError) return error.retryable || error.code.endsWith('queue-full') || error.code.endsWith('timeout')
  return false
}

/**
 * Ask for confirmation, tolerating a non-browser render (tests, SSR).
 *
 * A missing `window` must not crash the panel: the destructive action simply
 * proceeds unconfirmed, which is what a headless environment can express.
 */
function confirmInBrowser(message: string): boolean {
  if (typeof window === 'undefined' || typeof window.confirm !== 'function') return true
  return window.confirm(message)
}

/** The file extension for a download name, derived from the stored media type. */
function extensionFor(mediaType: string): string {
  switch (mediaType) {
    case 'image/png':
      return '.png'
    case 'image/jpeg':
      return '.jpg'
    case 'image/webp':
      return '.webp'
    case 'image/gif':
      return '.gif'
    case 'video/mp4':
      return '.mp4'
    case 'video/webm':
      return '.webm'
    default:
      return ''
  }
}

/** Format a duration as a short seconds string. */
function formatSeconds(durationMs: number | undefined): string {
  if (durationMs === undefined) return ''
  return (durationMs / 1000).toFixed(1)
}

/** A human summary of the parameters actually sent, one entry per value. */
function paramFacts(generation: Generation): string[] {
  const parts: string[] = []
  for (const [key, value] of Object.entries(generation.params)) {
    // `seed=0` is a legitimate value, so only empty and null are skipped.
    if (key === 'model' || value === null || value === '') continue
    parts.push(`${key}=${String(value)}`)
  }
  return parts
}

/** Resolve the expected pixel dimensions for a draft, when the table knows them. */
function expectedDimensions(kind: MediaKind, size: string, ratio: string): readonly [number, number] | undefined {
  const table = kind === 'image' ? IMAGE_DIMENSIONS_REF : VIDEO_DIMENSIONS_REF
  const row = table[ratio as keyof typeof table] as Record<string, readonly [number, number]> | undefined
  return row?.[size]
}

/** The width/height of an aspect-ratio label, e.g. `16:9` → `[16, 9]`. */
function ratioParts(ratio: string): readonly [number, number] {
  const parts = ratio.split(':').map((part) => Number(part))
  const width = parts[0]
  const height = parts[1]
  if (width === undefined || height === undefined) return [1, 1]
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return [1, 1]
  return [width, height]
}

/** A tiny proportional box drawn from a ratio label, sized to fit `box` px. */
function RatioGlyph({ ratio, box = 15 }: { readonly ratio: string; readonly box?: number }): JSX.Element {
  const [width, height] = ratioParts(ratio)
  const scale = box / Math.max(width, height)
  return (
    <span
      className="agnes__ratioGlyph"
      aria-hidden="true"
      style={{ width: `${String(Math.max(6, Math.round(width * scale)))}px`, height: `${String(Math.max(6, Math.round(height * scale)))}px` }}
    />
  )
}

// ---------------------------------------------------------------------------
// Controls
// ---------------------------------------------------------------------------

/** One option for a segmented control or a chip row. */
interface Option<T extends string> {
  readonly value: T
  readonly label: string
}

/**
 * A segmented single-choice control.
 *
 * Used for two to four mutually exclusive values where the alternatives should
 * stay visible. Every option is a real `<button>` inside a `radiogroup`, so
 * keyboard users get arrow-free tabbing and screen readers announce the state.
 */
function Segmented<T extends string>(props: {
  t: Translate
  label: string
  value: T
  options: readonly Option<T>[]
  disabled: boolean
  onChange: (value: T) => void
}): JSX.Element {
  const { t, label, value, options, disabled, onChange } = props
  return (
    <div className="agnes__label">
      <span>{label}</span>
      <div className="agnes__seg" role="radiogroup" aria-label={label}>
        {options.map((option) => (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={option.value === value}
            className={option.value === value ? 'agnes__segBtn agnes__segBtn--on' : 'agnes__segBtn'}
            disabled={disabled}
            onClick={() => onChange(option.value)}
          >
            {option.label}
          </button>
        ))}
      </div>
    </div>
  )
}

/**
 * A chip row for larger option sets.
 *
 * Eight aspect ratios or nine durations do not fit a segmented control without
 * shrinking the labels past legibility, so each value becomes a pill. A ratio
 * pill also draws itself, which is faster to scan than reading "21:9".
 */
function Chips<T extends string>(props: {
  label: string
  value: T
  options: readonly Option<T>[]
  disabled: boolean
  showRatio: boolean
  onChange: (value: T) => void
}): JSX.Element {
  const { label, value, options, disabled, showRatio, onChange } = props
  return (
    <div className="agnes__label">
      <span>{label}</span>
      <div className="agnes__chips" role="radiogroup" aria-label={label}>
        {options.map((option) => (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={option.value === value}
            className={option.value === value ? 'agnes__chip agnes__chip--on' : 'agnes__chip'}
            disabled={disabled}
            onClick={() => onChange(option.value)}
          >
            {showRatio ? <RatioGlyph ratio={option.value} /> : null}
            {option.label}
          </button>
        ))}
      </div>
    </div>
  )
}

/** One `<select>` with its own chevron; `appearance: none` removes the native one. */
function SelectField(props: {
  label: string
  value: string
  options: readonly Option<string>[]
  disabled: boolean
  onChange: (value: string) => void
}): JSX.Element {
  const { label, value, options, disabled, onChange } = props
  return (
    <label className="agnes__label">
      {label}
      <span className="agnes__selectWrap">
        <select
          className="agnes__field"
          value={value}
          disabled={disabled}
          onChange={(event) => onChange(event.target.value)}
        >
          {options.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
        <span className="agnes__chevron">
          <IconChevron />
        </span>
      </span>
    </label>
  )
}

/** The prompt field with its own footer: character count and example chips. */
function PromptBox(props: {
  t: Translate
  value: string
  disabled: boolean
  examples: readonly string[]
  onChange: (value: string) => void
  /** Whether a key is configured; optimization needs the same upstream call. */
  configured: boolean
  /** Run the optimizer; resolves with the rewritten prompt. */
  onOptimize: () => Promise<string>
}): JSX.Element {
  const { t, value, disabled, examples, onChange, configured, onOptimize } = props
  const nearLimit = value.length > LIMITS.prompt * 0.9
  const [optimizing, setOptimizing] = useState(false)
  const [optimizedFrom, setOptimizedFrom] = useState<string | null>(null)
  const [optimizeError, setOptimizeError] = useState<string | null>(null)

  /**
   * Rewrite the prompt, keeping the original so the edit is reversible.
   *
   * An optimizer that silently replaces the user's words is worse than none, so
   * the pre-optimization text is held until the user accepts it by editing.
   */
  const optimize = async (): Promise<void> => {
    if (value.trim() === '' || optimizing) return
    setOptimizing(true)
    setOptimizeError(null)
    const previous = value
    try {
      const improved = await onOptimize()
      onChange(improved)
      setOptimizedFrom(previous)
    } catch {
      setOptimizeError(t('error.optimizeFailed'))
    } finally {
      setOptimizing(false)
    }
  }

  return (
    <div className="agnes__form">
      <div className="agnes__label">
        <span>{t('form.prompt')}</span>
        <div className="agnes__promptBox">
          <textarea
            className="agnes__prompt"
            value={value}
            maxLength={LIMITS.prompt}
            disabled={disabled || optimizing}
            aria-label={t('form.prompt')}
            placeholder={t('form.promptPlaceholder')}
            onChange={(event) => {
              // Editing after an optimization is an acceptance of the rewrite, so
              // the offers to undo or re-run disappear.
              if (optimizedFrom !== null) setOptimizedFrom(null)
              onChange(event.target.value)
            }}
          />
          <div className="agnes__promptFoot">
            <button
              type="button"
              className="agnes__optimize"
              disabled={disabled || optimizing || !configured || value.trim() === ''}
              title={t('form.optimizeHint')}
              onClick={() => void optimize()}
            >
              <IconSpark />
              {optimizing ? t('form.optimizing') : t('form.optimize')}
            </button>
            {optimizedFrom !== null ? (
              <>
                <span className="agnes__optimizedTag">{t('form.optimized')}</span>
                <button
                  type="button"
                  className="agnes__undo"
                  disabled={optimizing}
                  onClick={() => {
                    onChange(optimizedFrom)
                    setOptimizedFrom(null)
                  }}
                >
                  {t('form.optimizeUndo')}
                </button>
              </>
            ) : null}
            <span className="agnes__counter" data-near={nearLimit ? 'true' : 'false'} style={nearLimit ? { color: 'var(--a-warn)' } : undefined}>
              {value.length} / {LIMITS.prompt}
            </span>
          </div>
        </div>
      </div>
      {optimizeError === null ? null : (
        <span className="agnes__hint" role="alert">
          {optimizeError}
        </span>
      )}
      <div className="agnes__examples">
        <span className="agnes__hint">{t('form.examples')}</span>
        {examples.map((example, index) => (
          <button
            key={index}
            type="button"
            className="agnes__example"
            disabled={disabled}
            title={example}
            onClick={() => onChange(example)}
          >
            {example.length > 26 ? `${example.slice(0, 26)}…` : example}
          </button>
        ))}
      </div>
    </div>
  )
}

/** The editable reference-URL list shared by both forms. */
function ReferenceList(props: {
  t: Translate
  urls: string[]
  disabled: boolean
  max: number
  onChange: (urls: string[]) => void
}): JSX.Element {
  const { t, urls, disabled, max, onChange } = props
  return (
    <div className="agnes__refs">
      <span className="agnes__label">
        {t('form.references')}
        {urls.map((url, index) => (
          <span className="agnes__refRow" key={index}>
            <input
              className="agnes__field"
              type="url"
              value={url}
              disabled={disabled}
              aria-label={`${t('form.references')} ${String(index + 1)}`}
              placeholder={t('form.referencePlaceholder')}
              onChange={(event) => {
                const next = [...urls]
                next[index] = event.target.value
                onChange(next)
              }}
            />
            <button
              type="button"
              className="agnes__iconBtn agnes__iconBtn--danger"
              disabled={disabled}
              aria-label={t('form.removeReference')}
              title={t('form.removeReference')}
              onClick={() => onChange(urls.filter((_entry, position) => position !== index))}
            >
              <IconTrash />
            </button>
          </span>
        ))}
      </span>
      <button
        type="button"
        className="agnes__refAdd"
        disabled={disabled || urls.length >= max}
        onClick={() => onChange([...urls, ''])}
      >
        <IconPlus />
        {t('form.addReference')}
      </button>
    </div>
  )
}

// ---------------------------------------------------------------------------
// Polling
// ---------------------------------------------------------------------------

/**
 * How often the panel re-reads the Host while a job is in flight.
 *
 * The Host is the authority on running work, so the panel must ask. 1.5s is fast
 * enough that a finishing image feels immediate and slow enough that a 15-minute
 * video costs ~600 small requests rather than thousands.
 */
const POLL_MS = 1500

// ---------------------------------------------------------------------------
// Image viewer
// ---------------------------------------------------------------------------

/** Lowest zoom: the picture fits the stage. */
const VIEWER_MIN_ZOOM = 1
/** Highest zoom: far enough in to read one pixel of a 4K render. */
const VIEWER_MAX_ZOOM = 8
/** The zoom a click on the picture jumps to, and back from. */
const VIEWER_CLICK_ZOOM = 2
/** One wheel notch or one button press multiplies the zoom by this. */
const VIEWER_ZOOM_STEP = 1.25
/** Pointer travel, in px, before a press counts as a pan instead of a click. */
const VIEWER_DRAG_THRESHOLD = 3

/** Zoom plus pan, as the picture's transform expresses it. */
interface ViewerTransform {
  readonly zoom: number
  readonly x: number
  readonly y: number
}

/** The resting transform: fitted, centred. */
const VIEWER_IDENTITY: ViewerTransform = { zoom: VIEWER_MIN_ZOOM, x: 0, y: 0 }

/** Keep a zoom inside the declared range, tolerating a NaN from a bad event. */
function clampViewerZoom(value: number): number {
  if (!Number.isFinite(value)) return VIEWER_MIN_ZOOM
  return Math.min(VIEWER_MAX_ZOOM, Math.max(VIEWER_MIN_ZOOM, value))
}

/**
 * The in-panel image viewer.
 *
 * Why this exists instead of a new-window link: the stored media URL is a
 * same-origin, session-authenticated path. The Desktop shell denies every popup
 * the page requests, so `target="_blank"` did nothing at all, and opening the URL
 * in an external browser would answer 401 anyway. The panel therefore owns the
 * zoom itself and never leaves the window.
 *
 * It renders in the component tree under a `position: fixed` overlay rather than
 * through a portal: the browser bundle's module envelope can only resolve
 * `react`, so importing `react-dom` would break module loading.
 *
 * Keyboard: Escape closes, arrows step between pictures, +/- zoom, 0 resets. The
 * arrows matter more than they look — a gallery is browsed, and forcing a close
 * and a re-open per picture makes a viewer useless for comparison.
 */
function ImageViewer(props: {
  t: Translate
  generation: Generation
  asset: GenerationAsset
  position: { readonly index: number; readonly total: number }
  onPrev?: () => void
  onNext?: () => void
  onClose: () => void
}): JSX.Element {
  const { t, generation, asset, position, onPrev, onNext, onClose } = props
  const [view, setView] = useState<ViewerTransform>(VIEWER_IDENTITY)
  const [dragging, setDragging] = useState(false)
  const stageRef = useRef<HTMLDivElement | null>(null)
  const imageRef = useRef<HTMLImageElement | null>(null)
  const closeRef = useRef<HTMLButtonElement | null>(null)
  /** The committed transform, so the native wheel listener never reads a stale value. */
  const latest = useRef<ViewerTransform>(VIEWER_IDENTITY)
  latest.current = view
  /** The live pan; a ref because a pointer move must not re-render per frame. */
  const pan = useRef<{
    pointerId: number
    startX: number
    startY: number
    originX: number
    originY: number
    moved: boolean
  } | null>(null)
  /** Set when a pan ended, so its trailing click does not toggle the zoom. */
  const suppressClick = useRef(false)

  // Land focus inside the dialog, on the safe action.
  useEffect(() => {
    closeRef.current?.focus()
  }, [])

  /**
   * Scale about one screen point.
   *
   * `translate(x, y) scale(z)` scales about the picture's own centre, so a plain
   * zoom drifts the detail the user aimed at off screen. Keeping the point under
   * the cursor fixed needs the element's UNTRANSFORMED centre, and
   * `getBoundingClientRect()` already includes the translate — so the base centre
   * is the current rect centre minus the current pan.
   */
  const zoomAt = useCallback((nextZoom: number, clientX: number, clientY: number): void => {
    const target = clampViewerZoom(nextZoom)
    const current = latest.current
    const node = imageRef.current
    if (target <= VIEWER_MIN_ZOOM || node === null) {
      // Returning to 1x always recentres: a picture left off-centre at fit zoom
      // reads as a bug, not as a remembered position.
      setView(VIEWER_IDENTITY)
      return
    }
    const rect = node.getBoundingClientRect()
    const baseX = rect.left + rect.width / 2 - current.x
    const baseY = rect.top + rect.height / 2 - current.y
    const ux = clientX - baseX
    const uy = clientY - baseY
    const ratio = target / current.zoom
    setView({
      zoom: target,
      x: ux - ratio * (ux - current.x),
      y: uy - ratio * (uy - current.y),
    })
  }, [])

  /** Zoom about the middle of the stage, for the button controls. */
  const zoomFromButton = useCallback(
    (factor: number): void => {
      const node = stageRef.current
      if (node === null) {
        zoomAt(latest.current.zoom * factor, 0, 0)
        return
      }
      const rect = node.getBoundingClientRect()
      zoomAt(latest.current.zoom * factor, rect.left + rect.width / 2, rect.top + rect.height / 2)
    },
    [zoomAt],
  )

  // Keyboard shortcuts. Bound on the window rather than on the overlay so they
  // work whatever holds focus, and removed on unmount so closing leaves no
  // global trace.
  useEffect(() => {
    if (typeof window === 'undefined') return undefined
    const onKeyDown = (event: KeyboardEvent): void => {
      switch (event.key) {
        case 'Escape':
          event.preventDefault()
          onClose()
          return
        case 'ArrowLeft':
          if (onPrev === undefined) return
          event.preventDefault()
          onPrev()
          return
        case 'ArrowRight':
          if (onNext === undefined) return
          event.preventDefault()
          onNext()
          return
        case '+':
        case '=':
          event.preventDefault()
          zoomFromButton(VIEWER_ZOOM_STEP)
          return
        case '-':
        case '_':
          event.preventDefault()
          zoomFromButton(1 / VIEWER_ZOOM_STEP)
          return
        case '0':
          event.preventDefault()
          setView(VIEWER_IDENTITY)
          return
        default:
          return
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [onClose, onNext, onPrev, zoomFromButton])

  // A new picture starts fitted: carrying the previous zoom and pan across a
  // navigation would show the next picture cropped to wherever the last one was.
  useEffect(() => {
    setView(VIEWER_IDENTITY)
  }, [generation.id])

  // Wheel zoom is bound natively and non-passively: React's synthetic wheel
  // listener is passive at the root, so `preventDefault()` there is ignored and
  // the panel behind the overlay would scroll while the user zooms.
  useEffect(() => {
    const node = stageRef.current
    if (node === null || typeof node.addEventListener !== 'function') return undefined
    const onWheel = (event: WheelEvent): void => {
      event.preventDefault()
      const factor = event.deltaY < 0 ? VIEWER_ZOOM_STEP : 1 / VIEWER_ZOOM_STEP
      zoomAt(latest.current.zoom * factor, event.clientX, event.clientY)
    }
    node.addEventListener('wheel', onWheel, { passive: false })
    return () => {
      node.removeEventListener('wheel', onWheel)
    }
  }, [zoomAt])

  const endPan = (): void => {
    suppressClick.current = pan.current?.moved === true
    pan.current = null
    setDragging(false)
  }

  const onPointerDown = (event: ReactPointerEvent<HTMLImageElement>): void => {
    if (latest.current.zoom <= VIEWER_MIN_ZOOM) return
    // A synthetic pointer event can arrive without usable coordinates (jsdom has
    // no PointerEvent, and an assistive tool may omit them). Starting a pan from
    // an undefined origin would write `translate(NaNpx, NaNpx)` and blank the
    // picture, so such an event simply does not begin a pan.
    if (!Number.isFinite(event.clientX) || !Number.isFinite(event.clientY)) return
    pan.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      originX: latest.current.x,
      originY: latest.current.y,
      moved: false,
    }
    setDragging(true)
    // Capture keeps the pan alive when the pointer leaves the picture. A DOM
    // without pointer capture (jsdom) simply keeps the element handlers.
    if (typeof event.currentTarget.setPointerCapture === 'function') {
      event.currentTarget.setPointerCapture(event.pointerId)
    }
  }

  const onPointerMove = (event: ReactPointerEvent<HTMLImageElement>): void => {
    const live = pan.current
    if (live === null || live.pointerId !== event.pointerId) return
    if (!Number.isFinite(event.clientX) || !Number.isFinite(event.clientY)) return
    const dx = event.clientX - live.startX
    const dy = event.clientY - live.startY
    if (!live.moved && Math.abs(dx) + Math.abs(dy) < VIEWER_DRAG_THRESHOLD) return
    live.moved = true
    setView((previous) => ({ ...previous, x: live.originX + dx, y: live.originY + dy }))
  }

  const onPointerEnd = (event: ReactPointerEvent<HTMLImageElement>): void => {
    const live = pan.current
    if (live !== null && live.pointerId === event.pointerId && typeof event.currentTarget.releasePointerCapture === 'function') {
      try {
        event.currentTarget.releasePointerCapture(event.pointerId)
      } catch {
        // The capture may already be gone; ending the pan is what matters.
      }
    }
    endPan()
  }

  const onImageClick = (event: ReactMouseEvent<HTMLImageElement>): void => {
    const suppressed = suppressClick.current
    suppressClick.current = false
    if (suppressed) return
    const current = latest.current
    zoomAt(current.zoom > VIEWER_MIN_ZOOM ? VIEWER_MIN_ZOOM : VIEWER_CLICK_ZOOM, event.clientX, event.clientY)
  }

  /** Only the backdrop itself closes: the bar and the stage are not dismissals. */
  const onBackdropClick = (event: ReactMouseEvent<HTMLDivElement>): void => {
    if (event.target === event.currentTarget) onClose()
  }

  const pannable = view.zoom > VIEWER_MIN_ZOOM
  const facts = [
    generation.model,
    asset.width !== undefined && asset.height !== undefined ? `${String(asset.width)}×${String(asset.height)}` : undefined,
    ...paramFacts(generation),
    formatSeconds(generation.durationMs) === '' ? undefined : t('gallery.took', { seconds: formatSeconds(generation.durationMs) }),
  ].filter((entry): entry is string => entry !== undefined && entry !== '')

  return (
    <div
      className="agnes__lightbox"
      role="dialog"
      aria-modal="true"
      aria-label={t('gallery.viewer')}
      onClick={onBackdropClick}
    >
      <div className="agnes__lightboxBar">
        <span className="agnes__lightboxMeta">
          <span className="agnes__lightboxTitle">{generation.prompt}</span>
          <span className="agnes__lightboxSub">
            {facts.join(' · ')}
            {position.total > 1 ? ` · ${t('gallery.position', { index: position.index + 1, total: position.total })}` : ''}
          </span>
        </span>

        <span className="agnes__lightboxGroup">
          <button
            type="button"
            className="agnes__lightboxBtn agnes__lightboxZoomOut"
            aria-label={t('gallery.zoomOut')}
            title={t('gallery.zoomOut')}
            disabled={view.zoom <= VIEWER_MIN_ZOOM}
            onClick={() => zoomFromButton(1 / VIEWER_ZOOM_STEP)}
          >
            <IconZoomOut />
          </button>
          <span className="agnes__lightboxZoom">{Math.round(view.zoom * 100)}%</span>
          <button
            type="button"
            className="agnes__lightboxBtn agnes__lightboxZoomIn"
            aria-label={t('gallery.zoomIn')}
            title={t('gallery.zoomIn')}
            disabled={view.zoom >= VIEWER_MAX_ZOOM}
            onClick={() => zoomFromButton(VIEWER_ZOOM_STEP)}
          >
            <IconZoomIn />
          </button>
          <button
            type="button"
            className="agnes__lightboxBtn agnes__lightboxReset"
            aria-label={t('gallery.resetZoom')}
            title={t('gallery.resetZoom')}
            disabled={view.zoom === VIEWER_MIN_ZOOM && view.x === 0 && view.y === 0}
            onClick={() => setView(VIEWER_IDENTITY)}
          >
            <IconReset />
          </button>
        </span>

        <a
          className="agnes__lightboxSave"
          href={asset.src}
          download={`agnes-${generation.id}${extensionFor(asset.mediaType)}`}
        >
          <IconDownload />
          {t('gallery.download')}
        </a>

        <button
          type="button"
          className="agnes__lightboxBtn agnes__lightboxClose"
          aria-label={t('gallery.close')}
          title={t('gallery.close')}
          ref={closeRef}
          onClick={onClose}
        >
          <IconClose />
        </button>
      </div>

      <div
        className={pannable ? 'agnes__lightboxStage agnes__lightboxStage--pannable' : 'agnes__lightboxStage'}
        ref={stageRef}
        data-panning={dragging}
      >
        {onPrev === undefined ? null : (
          <button type="button" className="agnes__lightboxNav agnes__lightboxNav--prev" aria-label={t('gallery.prev')} title={t('gallery.prev')} onClick={onPrev}>
            <IconArrowLeft />
          </button>
        )}
        <img
          className="agnes__lightboxImage"
          ref={imageRef}
          src={asset.src}
          alt={generation.prompt}
          draggable={false}
          data-dragging={dragging}
          style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.zoom})` }}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerEnd}
          onPointerCancel={onPointerEnd}
          onClick={onImageClick}
        />
        {onNext === undefined ? null : (
          <button type="button" className="agnes__lightboxNav agnes__lightboxNav--next" aria-label={t('gallery.next')} title={t('gallery.next')} onClick={onNext}>
            <IconArrowRight />
          </button>
        )}
      </div>

      <div className="agnes__lightboxFoot">
        <span className="agnes__lightboxHint">{t('gallery.hint')}</span>
        {position.total > 1 ? (
          <span className="agnes__lightboxHint">
            <kbd className="agnes__lightboxKbd">←</kbd>
            <kbd className="agnes__lightboxKbd">→</kbd>
            {t('gallery.hintNav')}
          </span>
        ) : null}
      </div>
    </div>
  )
}

// ---------------------------------------------------------------------------
// Version chains
// ---------------------------------------------------------------------------

/** One lineage: every record that chains back to the same original result. */
interface VersionChain {
  /** The newest member, which is what the stack shows on top. */
  readonly head: Generation
  /**
   * The chain's identity: the id of its root ancestor.
   *
   * Expansion is keyed by this rather than by the head. The head changes every
   * time a new version settles, and losing the expanded state at exactly that
   * moment would make the panel snap shut under the user's pointer.
   */
  readonly rootId: string
  /**
   * Every member, newest first.
   *
   * A version's index in the gallery is its ACTUAL creation order, not its
   * position in this array: a chain can lose a member (deleted, evicted) without
   * the remaining versions renumbering themselves.
   */
  readonly members: readonly Generation[]
}

/** How deep a lineage is followed before it is treated as a root. */
const CHAIN_MAX_DEPTH = 64

/**
 * Group records into lineages, preserving the gallery's newest-first order.
 *
 * "继续编辑" is meant to read as one result that got better, not as unrelated
 * cards: the panel therefore renders one card per lineage instead of one per
 * record. The position is the newest member's, so a chain climbs the gallery as
 * the user keeps editing it.
 *
 * A `derivedFrom` pointing at a record that no longer exists (deleted, or evicted
 * by the history cap) makes that record a root rather than an orphan: the chain
 * must survive losing its origin, because the remaining versions are still real
 * results the user can act on.
 */
export function chainsOf(generations: readonly Generation[]): VersionChain[] {
  const byId = new Map<string, Generation>()
  for (const generation of generations) byId.set(generation.id, generation)

  /** Walk to the root of one record, bounding the depth against a cycle. */
  const rootOf = (generation: Generation): string => {
    let current = generation
    for (let depth = 0; depth < CHAIN_MAX_DEPTH; depth += 1) {
      const parentId = current.derivedFrom
      if (parentId === undefined) return current.id
      const parent = byId.get(parentId)
      // A missing parent is a broken link, not a reason to hide the record.
      if (parent === undefined || parent.id === current.id) return current.id
      current = parent
    }
    return current.id
  }

  const members = new Map<string, Generation[]>()
  const order: string[] = []
  for (const generation of generations) {
    const root = rootOf(generation)
    const bucket = members.get(root)
    if (bucket === undefined) {
      members.set(root, [generation])
      order.push(root)
    } else {
      bucket.push(generation)
    }
  }
  return order.map((root) => {
    const bucket = members.get(root) ?? []
    // `generations` is already newest-first, so each bucket is too. The ROOT is
    // the oldest surviving version, not necessarily the record the chain began
    // with: an evicted origin is gone, and the oldest remaining version is what
    // identifies the lineage from then on.
    const head = bucket[0] ?? (generations[0] as Generation)
    return { head, rootId: root, members: bucket }
  })
}

/**
 * The version index a flip lands on.
 *
 * Clamped, not wrapped: this is a stack of cards with two ends, and a swipe at
 * the end that silently jumped back to the other end would read as an ignored
 * input. Every version stays reachable with the pager's arrows or by expanding.
 */
export function stepIndex(index: number, count: number, step: number): number {
  if (count <= 1) return 0
  const next = index + step
  if (next < 0) return 0
  if (next > count - 1) return count - 1
  return next
}

/**
 * How many blank card backs peek out behind the face.
 *
 * The reference is WeChat's card stack: the face is exactly the size of a single
 * card, and the versions below it show only their right/bottom edges. Three fit
 * because each one steps 4px (`--agnes-deck-step`) and the grid gap is 18px.
 */
const STACK_EDGES = 3

/** How long one draw lasts before the target version is committed. */
const STACK_DRAW_MS = 360

/**
 * How far, in CSS pixels, a horizontal wheel gesture must travel to draw.
 *
 * Trackpads emit a stream of small deltas during one two-finger swipe, so the
 * travel is accumulated and reset after each draw: one flick is one version,
 * and a long flick can walk several. The threshold is deliberately small — this
 * should feel like the photo stack in a chat app, not like a scroll barrier.
 */
const SWIPE_COMMIT = 26

/**
 * How far a pointer must travel horizontally before it counts as a drag rather
 * than a click on the picture.
 */
const DRAG_START = 12

/** How far a drag must travel to commit to the neighbouring version. */
const DRAG_COMMIT = 44

/** How long without wheel input before the accumulated travel is reset. */
const SWIPE_IDLE_MS = 420

/** One draw in progress: the record leaving and the one arriving. */
interface StackSwitch {
  readonly fromId: string
  readonly toId: string
  /** 1 = older (drawn forward), -1 = newer (put back). */
  readonly dir: 1 | -1
}

/** Whether the OS asks for reduced motion, so a draw commits without animating. */
function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  )
}

/**
 * One lineage rendered as a WeChat-style stack of cards.
 *
 * ## Interaction contract
 *
 * - **Face.** The newest version is the face of the stack, in the same 4:3
 *   frame as any single card. Flipping to an older version is how that
 *   version is opened, downloaded, continued or deleted.
 * - **Card backs.** Up to three blank card backs (`.agnes__stackEdge`) are
 *   drawn OUTSIDE the card, offset to the right and down. They are decoration:
 *   no picture is painted on them, they take no layout space, they cannot be
 *   clicked, and they never cover the face. That is what keeps the face at the
 *   same size as a single card while still saying "there are more below".
 * - **Draw.** A horizontal gesture — trackpad swipe, shift+wheel, pointer drag,
 *   the pager arrows, or the arrow keys — moves one version. The old picture
 *   is drawn off to the upper left, the new one rises from the card-back
 *   position and settles; the card backs shift one step forward.
 * - **Escape hatch.** 展开 replaces the stack with one card per version. The
 *   expanded first card carries the same toggle pill in the same corner, now
 *   labelled 收起.
 */
function VersionStack(props: {
  t: Translate
  chain: VersionChain
  retryingIds: ReadonlySet<string>
  retryJobs: ReadonlyMap<string, RunningJob>
  refiningId: string | undefined
  disabled: boolean
  onDelete: (id: string) => void
  onRetry: (generation: Generation) => void
  onRetryAll: (generation: Generation) => void
  onCancelJob: (generation: Generation) => void
  onOpen: (generation: Generation, opener: Element | null) => void
  onDetails: (generation: Generation, opener: Element | null) => void
  onEdit: (generation: Generation) => void
  onExpand: (rootId: string, expanded: boolean) => void
  expanded: boolean
  /** Whether the gallery is in multi-select mode (cards become checkboxes). */
  selecting: boolean
  /** The record ids currently selected in multi-select mode. */
  picked: ReadonlySet<string>
  /** Toggle each given record id; one card can stand for a whole lineage. */
  onTogglePick: (ids: readonly string[]) => void
  /** The record a new version is currently being generated FROM, if any. */
  pendingFrom: string | undefined
}): JSX.Element {
  const { t, chain, expanded, onExpand, pendingFrom, disabled, refiningId } = props
  const { members, head } = chain
  /**
   * The version the user flipped or clicked to, or null for "whatever is newest".
   *
   * Held as a record id rather than an index: a new version settling shifts
   * every index by one, and an index-based selection would silently slide to a
   * different picture exactly when the user is watching the new one arrive.
   */
  const [pinnedId, setPinnedId] = useState<string | null>(null)
  /** The draw currently animating, or null. */
  const [switching, setSwitching] = useState<StackSwitch | null>(null)
  const mediaRef = useRef<HTMLDivElement | null>(null)
  /** Wheel travel accumulated inside the current gesture. */
  const wheelRef = useRef({ travel: 0, at: 0 })
  /** The drag in progress, or null. Tracked in a ref so a move never renders. */
  const dragRef = useRef<{ x: number; y: number; dx: number; active: boolean } | null>(null)
  /** When a drag last ended, so the picture's click can be suppressed. */
  const draggedAt = useRef(0)
  /** The timer that commits a draw, cleared on unmount. */
  const switchTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  /** The live member list, so a draw can commit even if the Host polled mid-flight. */
  const membersRef = useRef<readonly Generation[]>(members)
  membersRef.current = members

  useEffect(() => {
    return () => {
      if (switchTimer.current !== null) clearTimeout(switchTimer.current)
    }
  }, [])

  const at = pinnedId === null ? -1 : members.findIndex((member) => member.id === pinnedId)
  // A selected version can be deleted or evicted while it is on the face, so the
  // resolved index is clamped instead of trusted.
  const index = at < 0 ? 0 : at
  const current = members[index] ?? head
  /** How many older versions are still behind the face. */
  const remaining = Math.max(0, members.length - 1 - index)
  const retryJobOf = (generation: Generation): RunningJob | undefined => props.retryJobs.get(generation.id)

  /**
   * One version's media, with its own retry/refining state.
   *
   * The face and its immediate neighbours load eagerly: the hidden shots are
   * already mounted, but `loading="lazy"` would defer exactly the picture a
   * first draw needs.
   */
  const mediaOf = (generation: Generation, eager: boolean): JSX.Element => (
    <CardMedia
      t={t}
      generation={generation}
      retrying={props.retryingIds.has(generation.id)}
      retryJob={retryJobOf(generation)}
      eager={eager}
      onOpen={props.onOpen}
    />
  )

  /** One version's body and actions, acting on that version only. */
  const bodyOf = (generation: Generation, versionLabel?: string): JSX.Element => (
    <CardBody
      t={t}
      generation={generation}
      retrying={props.retryingIds.has(generation.id)}
      retryJob={retryJobOf(generation)}
      refining={refiningId === generation.id}
      disabled={disabled}
      onDelete={props.onDelete}
      onRetry={props.onRetry}
      onRetryAll={props.onRetryAll}
      onCancelJob={() => props.onCancelJob(generation)}
      onOpen={props.onOpen}
      onDetails={props.onDetails}
      onEdit={props.onEdit}
      {...(versionLabel === undefined ? {} : { versionLabel })}
    />
  )

  // One version is not a pile: it keeps the ordinary card, chrome free.
  if (members.length === 1) {
    if (props.selecting) {
      return (
        <SelectCard
          t={t}
          generation={head}
          count={1}
          picked={props.picked.has(head.id)}
          partial={false}
          onToggle={() => props.onTogglePick([head.id])}
        />
      )
    }
    const job = retryJobOf(head)
    return (
      <GenerationCard
        t={t}
        generation={head}
        retrying={props.retryingIds.has(head.id)}
        {...(job === undefined ? {} : { retryJob: job })}
        refining={refiningId === head.id}
        disabled={disabled}
        onDelete={props.onDelete}
        onRetry={props.onRetry}
        onRetryAll={props.onRetryAll}
        onCancelJob={() => props.onCancelJob(head)}
        onOpen={props.onOpen}
        onDetails={props.onDetails}
        onEdit={props.onEdit}
      />
    )
  }

  /*
   * Expanded: a header strip plus one ordinary card per version. The strip is
   * laid out as a full-width grid row (the gallery is a grid, and a fragment's
   * children are its items), so the versions still read as one group while each
   * keeps its own actions. The first card carries the collapse pill in the same
   * corner as the pile's expand pill, so the control never moves.
   */
  if (expanded && props.selecting) {
    return (
      <>
        {members.map((member) => (
          <SelectCard
            key={member.id}
            t={t}
            generation={member}
            count={1}
            picked={props.picked.has(member.id)}
            partial={false}
            onToggle={() => props.onTogglePick([member.id])}
          />
        ))}
      </>
    )
  }
  if (expanded) {
    return (
      <>
        <div className="agnes__stackExpandedBar" key={`${head.id}-bar`}>
          <span className="agnes__stackExpandedLabel">
            <IconLayers />
            {t('stack.versions', { count: members.length })}
          </span>
          <span className="agnes__spacer" />
        </div>
        {members.map((member, position) => {
          const job = retryJobOf(member)
          return (
            <GenerationCard
              key={member.id}
              t={t}
              generation={member}
              retrying={props.retryingIds.has(member.id)}
              {...(job === undefined ? {} : { retryJob: job })}
              refining={refiningId === member.id}
              disabled={disabled}
              onDelete={props.onDelete}
              onRetry={props.onRetry}
              onRetryAll={props.onRetryAll}
              onCancelJob={() => props.onCancelJob(member)}
              onOpen={props.onOpen}
              onDetails={props.onDetails}
              onEdit={props.onEdit}
              versionLabel={t('stack.position', { index: position + 1, total: members.length })}
              {...(position === 0
                ? {
                    chrome: (
                      <button
                        type="button"
                        className="agnes__stackExpand"
                        aria-expanded={true}
                        aria-label={t('stack.collapse')}
                        title={t('stack.collapse')}
                        onClick={() => onExpand(chain.rootId, false)}
                      >
                        <IconCollapse />
                        {t('stack.collapse')}
                      </button>
                    ),
                  }
                : {})}
            />
          )
        })}
      </>
    )
  }

  // A pile in pick mode selects its whole lineage; expanding it first is how a
  // single version becomes pickable on its own.
  if (props.selecting) {
    const pickedCount = members.filter((member) => props.picked.has(member.id)).length
    return (
      <SelectCard
        t={t}
        generation={current}
        count={members.length}
        picked={pickedCount === members.length}
        partial={pickedCount > 0 && pickedCount < members.length}
        onToggle={() => props.onTogglePick(members.map((member) => member.id))}
      />
    )
  }

  /**
   * Move to a version by index.
   *
   * Index 0 is the newest, and landing there clears the pin instead of pinning
   * it, so "follow new versions" stays reachable after the user has flipped
   * away — a freshly generated edit then still arrives on the face of the pile.
   */
  const land = (target: number): void => {
    const next = members[target]
    if (next === undefined) return
    setPinnedId(target === 0 ? null : next.id)
  }

  /**
   * Draw one version with the card-draw animation.
   *
   * The state commits only after the animation, so the caption and the pager
   * change when the new picture has landed. `switching` also acts as the busy
   * flag: a second draw cannot start mid-flight, and a Host poll that rewrites
   * the member list cannot desynchronise the animation from the record ids.
   */
  const draw = (step: number): void => {
    if (switching !== null) return
    const target = stepIndex(index, members.length, step)
    const next = members[target]
    if (next === undefined || next.id === current.id) return
    setSwitching({ fromId: current.id, toId: next.id, dir: step > 0 ? 1 : -1 })
    if (switchTimer.current !== null) clearTimeout(switchTimer.current)
    switchTimer.current = setTimeout(() => {
      const latest = membersRef.current
      const targetIndex = latest.findIndex((member) => member.id === next.id)
      // A record can vanish mid-draw (deleted here, evicted by the cap). Falling
      // back to the newest is the only safe face; a stale id would pin nothing.
      setPinnedId(targetIndex <= 0 ? null : next.id)
      setSwitching(null)
      switchTimer.current = null
    }, prefersReducedMotion() ? 0 : STACK_DRAW_MS)
  }

  /**
   * Trackpad and shift+wheel flipping.
   *
   * A vertical wheel is not ours: the gallery column scrolls, and swallowing
   * that would strand a user whose pointer happens to rest on a picture. Only a
   * horizontal intent flips, and it accumulates so one flick is one version.
   */
  const onWheel = (event: ReactWheelEvent<HTMLDivElement>): void => {
    if (switching !== null) return
    const horizontal = event.shiftKey && Math.abs(event.deltaX) < 1 ? event.deltaY : event.deltaX
    if (Math.abs(horizontal) < 0.5) return
    const wheel = wheelRef.current
    const now = Date.now()
    if (now - wheel.at > SWIPE_IDLE_MS) wheel.travel = 0
    wheel.at = now
    wheel.travel += horizontal
    if (Math.abs(wheel.travel) < SWIPE_COMMIT) return
    // A positive deltaX means the content itself travels left, which is the
    // gesture that draws the next card forward.
    const step = wheel.travel > 0 ? 1 : -1
    wheel.travel = 0
    draw(step)
  }

  /** Start tracking a possible drag over the picture, never over the chrome. */
  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (switching !== null) return
    if (event.pointerType === 'mouse' && event.button !== 0) return
    const target = event.target as HTMLElement | null
    if (target?.closest('.agnes__stackChrome') !== null) return
    dragRef.current = { x: event.clientX, y: event.clientY, dx: 0, active: false }
  }

  /**
   * Follow the pointer once the gesture is clearly horizontal.
   *
   * The whole hand of shots moves by a third of the travel and never by more
   * than 28px. It is a transform on the shots only: paint, not layout.
   */
  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const drag = dragRef.current
    if (drag === null || switching !== null) return
    const dx = event.clientX - drag.x
    const dy = event.clientY - drag.y
    if (!drag.active) {
      // A vertical move belongs to the scrolling column under the finger.
      if (Math.abs(dx) < DRAG_START || Math.abs(dx) <= Math.abs(dy)) return
      drag.active = true
      try {
        mediaRef.current?.setPointerCapture(event.pointerId)
      } catch {
        // jsdom and older engines do not implement pointer capture; the gesture
        // still works while the pointer stays over the stack.
      }
    }
    drag.dx = dx
    mediaRef.current?.style.setProperty('--agnes-drag', `${Math.max(-28, Math.min(28, dx * 0.34))}px`)
  }

  /** Decide on release whether the drag drew a version or was a click. */
  const endDrag = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const drag = dragRef.current
    dragRef.current = null
    mediaRef.current?.style.removeProperty('--agnes-drag')
    if (drag === null || !drag.active || switching !== null) return
    draggedAt.current = Date.now()
    try {
      mediaRef.current?.releasePointerCapture(event.pointerId)
    } catch {
      // See setPointerCapture: capture is an optimisation, not a requirement.
    }
    if (Math.abs(drag.dx) < DRAG_COMMIT) return
    draw(drag.dx > 0 ? -1 : 1)
  }

  /**
   * A drag ends where it started, over a button that opens the viewer: without
   * this the release would also count as a click and open the lightbox the user
   * was only trying to draw past.
   */
  const onClickCapture = (event: ReactMouseEvent<HTMLDivElement>): void => {
    if (Date.now() - draggedAt.current > 250) return
    event.preventDefault()
    event.stopPropagation()
  }

  /** Arrow keys draw once focus is anywhere inside the stack. */
  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    if (switching !== null) return
    if (event.key === 'ArrowRight') {
      draw(1)
      event.preventDefault()
      return
    }
    if (event.key === 'ArrowLeft') {
      draw(-1)
      event.preventDefault()
    }
  }

  return (
    <div className="agnes__stackWrap" data-switching={switching !== null ? 'true' : 'false'}>
      {/* The blank backs of the cards below the face. They live outside the
          card, are painted behind it, take no layout space and cannot be
          clicked: the face stays exactly the size of a single card. */}
      <div className="agnes__stackDeck" aria-hidden="true">
        {Array.from({ length: STACK_EDGES }, (_, position) => STACK_EDGES - position).map((depth) => (
          <span
            key={depth}
            className="agnes__stackEdge"
            data-depth={depth}
            style={{ opacity: depth <= remaining ? 1 : 0 }}
          />
        ))}
      </div>

      <article className={cardClassName(current, props.retryingIds.has(current.id), refiningId === current.id, ' agnes__card--stack')}>
        <div
          className="agnes__stackMedia"
          ref={mediaRef}
          role="group"
          aria-label={t('stack.versions', { count: members.length })}
          tabIndex={0}
          title={t('stack.hint')}
          onWheel={onWheel}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
          onClickCapture={onClickCapture}
          onKeyDown={onKeyDown}
        >
          <div className="agnes__stackShots">
            {members.map((member, position) => {
              const onFace = member.id === current.id
              const leaving = switching?.fromId === member.id
              const arriving = switching?.toId === member.id
              const classes = ['agnes__stackShot']
              if (arriving) classes.push(switching?.dir === 1 ? 'is-in-deck' : 'is-in-left')
              else if (leaving) classes.push(switching?.dir === 1 ? 'is-out-left' : 'is-out-right')
              else if (onFace) classes.push('is-on')
              return (
                <div
                  key={member.id}
                  className={classes.join(' ')}
                  /* Only the version actually being shown is exposed: every
                     version stays mounted so a draw never re-decodes a picture,
                     and without this the hidden ones would duplicate every
                     button and every description for a screen reader. */
                  aria-hidden={onFace ? undefined : 'true'}
                >
                  {mediaOf(member, Math.abs(position - index) <= 1 || arriving)}
                </div>
              )
            })}
          </div>

          <div className="agnes__stackChrome">
            <button
              type="button"
              className="agnes__stackExpand"
              aria-expanded={false}
              aria-label={t('stack.expand')}
              title={t('stack.expand')}
              onClick={() => onExpand(chain.rootId, true)}
            >
              <IconExpand />
              {t('stack.expand')}
            </button>

            <div className="agnes__stackPager" role="group" aria-label={t('stack.versions', { count: members.length })}>
              <button
                type="button"
                className="agnes__stackArrow"
                aria-label={t('gallery.prev')}
                title={t('gallery.prev')}
                disabled={index === 0 || switching !== null}
                onClick={() => draw(-1)}
              >
                <IconArrowLeft />
              </button>
              <span className="agnes__stackCounter" aria-hidden="true">
                {t('gallery.position', { index: index + 1, total: members.length })}
              </span>
              <button
                type="button"
                className="agnes__stackArrow"
                aria-label={t('gallery.next')}
                title={t('gallery.next')}
                disabled={index === members.length - 1 || switching !== null}
                onClick={() => draw(1)}
              >
                <IconArrowRight />
              </button>
            </div>

            {/* A new version being generated from one of these results is part
                of the story, so the stack says so without adding a row. */}
            {pendingFrom === undefined ? null : (
              <span className="agnes__stackPending" role="status">
                <span className="agnes__spinner" aria-hidden="true" />
                {t('stack.pending')}
              </span>
            )}

            <span className="agnes__srOnly" role="status" aria-live="polite">
              {t('stack.position', { index: index + 1, total: members.length })}
            </span>
          </div>
        </div>

        {/*
         * Every body shares one grid cell, so the card is always as tall as its
         * tallest version and drawing a card cannot change its height. That is
         * the layout half of "it shook".
         */}
        <div className="agnes__stackBodies">
          {members.map((member, position) => (
            <div
              key={member.id}
              className={position === index ? 'agnes__stackBody' : 'agnes__stackBody agnes__stackBody--off'}
              aria-hidden={position === index ? undefined : 'true'}
            >
              {bodyOf(member)}
            </div>
          ))}
        </div>
      </article>
    </div>
  )
}


// ---------------------------------------------------------------------------
// Continuous retry
// ---------------------------------------------------------------------------

/**
 * The seconds-remaining counter shown while a retry waits for its next attempt.
 *
 * It ticks on its own because nothing else changes during the wait: the Host is
 * asleep between tries, and a static "retrying" label for minutes is exactly what
 * looks like a hang. The deadline comes from the Host's `nextAttemptAt`, so this
 * never invents a schedule the Host is not following.
 */
function RetryCountdown(props: { t: Translate; until: number }): JSX.Element {
  const { t, until } = props
  const seconds = (target: number): number => Math.max(0, Math.ceil((target - Date.now()) / 1000))
  const [remaining, setRemaining] = useState(() => seconds(until))
  useEffect(() => {
    setRemaining(seconds(until))
    const timer = setInterval(() => setRemaining(seconds(until)), 1000)
    return () => clearInterval(timer)
  }, [until])
  return <span>{t('retry.waiting', { seconds: remaining })}</span>
}

// ---------------------------------------------------------------------------
// Gallery
// ---------------------------------------------------------------------------

/**
 * The placeholder card shown for one running job that has no record yet.
 *
 * Driven by the Host's in-flight list, so it also appears when the user comes
 * back to the studio while a job is still rendering elsewhere. A RETRY never
 * gets one of these: it reuses the failed record's card (see
 * {@link GenerationCard}), because a placeholder beside that card reads as a
 * second task and only merges back when the attempt settles.
 */
function PendingCard(props: { t: Translate; kind: MediaKind; onCancel: () => void }): JSX.Element {
  const { t, kind, onCancel } = props
  return (
    <article className="agnes__card agnes__card--pending">
      <div className="agnes__thumbFrame">
        <div className="agnes__pendingShine" />
        <span className="agnes__pendingBadge">
          <span className="agnes__spinner" />
          {kind === 'image' ? t('status.generatingImage') : t('status.generatingVideo')}
        </span>
      </div>
      <div className="agnes__cardBody">
        <span className="agnes__pendingLine" style={{ width: '72%' }} />
        <span className="agnes__pendingLine" style={{ width: '46%' }} />
        <div className="agnes__cardActions">
          <span className="agnes__hint">{t('hint.background')}</span>
          <span className="agnes__spacer" />
          <button type="button" className="agnes__open" onClick={onCancel}>
            {t('action.cancelJob')}
          </button>
        </div>
      </div>
    </article>
  )
}

/** The pixel dimensions of a finished record, when known. */
function cardDimensions(generation: Generation): string | undefined {
  const asset = generation.asset
  if (asset?.width === undefined || asset?.height === undefined) return undefined
  return `${String(asset.width)}×${String(asset.height)}`
}

/**
 * The one-line summary the card shows.
 *
 * Deliberately tiny: prompt, model, pixel size, and (only in the expanded group)
 * the version label. Everything else lives in the details dialog — the card's
 * job is to be scannable, not to be a debug printout.
 */
function cardMeta(generation: Generation, versionLabel?: string): string[] {
  const dimensions = cardDimensions(generation)
  return [generation.model, ...(dimensions === undefined ? [] : [dimensions]), ...(versionLabel === undefined ? [] : [versionLabel])]
}

/** One label/value row in the details dialog; omitted when empty. */
function DetailRow(props: { label: string; value: string | undefined }): JSX.Element | null {
  const { label, value } = props
  if (value === undefined || value === '') return null
  return (
    <div className="agnes__detailRow">
      <dt>{label}</dt>
      <dd title={value}>{value}</dd>
    </div>
  )
}

/** Read one flattened parameter as display text, skipping empty values. */
function paramValue(generation: Generation, key: string): string | undefined {
  const value = generation.params[key]
  if (value === undefined || value === null || value === '') return undefined
  return String(value)
}

/** A local, human-readable timestamp for the details dialog. */
function formatTimestamp(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  return date.toLocaleString(undefined, {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })
}

/**
 * Whether a retry is parked between attempts, and until when.
 *
 * That state must be told apart from "an attempt is running right now": the only
 * thing changing while a full queue drains is the clock, and a card that looks
 * busy for minutes reads as a hang.
 */
function retryWaitUntil(retryJob: RunningJob | undefined): number | undefined {
  if (retryJob?.nextAttemptAt === undefined) return undefined
  const at = Date.parse(retryJob.nextAttemptAt)
  return Number.isFinite(at) ? at : undefined
}

/** The CSS class list one card should carry for its state. */
function cardClassName(generation: Generation, retrying: boolean, refining: boolean, extra = ''): string {
  const base = retrying
    ? 'agnes__card agnes__card--retrying'
    : generation.status === 'failed'
      ? `agnes__card agnes__card--failed${refining ? ' agnes__card--refining' : ''}`
      : `agnes__card${refining ? ' agnes__card--refining' : ''}`
  return `${base}${extra}`
}

/** The picture (or player, skeleton, or error frame) at the top of one card. */
function CardMedia(props: {
  t: Translate
  generation: Generation
  retrying: boolean
  retryJob: RunningJob | undefined
  /**
   * Load the picture immediately instead of lazily.
   *
   * A stack keeps every version mounted so a draw is instant; `loading="lazy"`
   * would defer exactly the picture the first draw needs. Only the face and its
   * immediate neighbours are marked eager, so a long chain does not fetch every
   * picture on mount.
   */
  eager: boolean
  onOpen: (generation: Generation, opener: Element | null) => void
  /** Optional corner control (the expand / collapse pill). */
  chrome?: ReactNode
}): JSX.Element {
  const { t, generation, retrying, retryJob, eager, onOpen, chrome } = props
  const asset = generation.asset
  const isImage = generation.kind === 'image'
  const waitUntil = retryWaitUntil(retryJob)

  /** Wrap the media so the chrome can sit in the corner without nesting a
      button inside the picture button. */
  const framed = (content: JSX.Element): JSX.Element => (
    <div className="agnes__thumbWrap">
      {content}
      {chrome ?? null}
    </div>
  )

  if (retrying) {
    /* The card the user clicked BECOMES the progress card: same slot, same
       history row, so restarting a failed task cannot look like a second task
       appearing next to it. */
    return framed(
      <div className="agnes__thumbFrame">
        {/* A waiting retry keeps the failed picture's frame but dims the
            shimmer: nothing is being generated yet, and a moving animation
            during a multi-minute queue wait is what made the panel feel stuck
            rather than patient. */}
        <div className={waitUntil === undefined ? 'agnes__pendingShine' : 'agnes__pendingShine agnes__pendingShine--waiting'} />
        <span className="agnes__pendingBadge">
          {waitUntil === undefined ? <span className="agnes__spinner" aria-hidden="true" /> : <IconReset />}
          {waitUntil === undefined ? (
            isImage ? t('status.generatingImage') : t('status.generatingVideo')
          ) : (
            <RetryCountdown t={t} until={waitUntil} />
          )}
        </span>
      </div>,
    )
  }

  if (asset !== undefined && isImage) {
    return framed(
      <button
        type="button"
        className="agnes__thumbButton"
        onClick={(event) => onOpen(generation, event.currentTarget)}
        aria-label={`${t('gallery.viewer')}: ${generation.prompt.slice(0, 80)}`}
      >
        <img
          className="agnes__thumb"
          src={asset.src}
          alt={generation.prompt.slice(0, 160)}
          loading={eager ? 'eager' : 'lazy'}
          decoding="async"
          /* A native image drag would start the browser's own drag-and-drop and
             fire pointercancel, which is exactly the gesture the stack listens
             for. Nothing in this panel needs to drag a picture out, so the
             thumbnail is never a drag source. */
          draggable={false}
        />
        <span className="agnes__thumbVeil">
          <span className="agnes__thumbVeilInner">
            <IconExpand />
            {t('gallery.viewer')}
          </span>
        </span>
      </button>,
    )
  }

  if (asset !== undefined) {
    return framed(
      <div className="agnes__thumbFrame">
        <video className="agnes__thumb agnes__thumb--contain" src={asset.src} controls preload="metadata" />
      </div>,
    )
  }

  return framed(
    <div className="agnes__thumbFrame">
      <div className="agnes__thumbEmpty">
        <IconAlert />
      </div>
    </div>,
  )
}

/**
 * The prompt, summary and action row of one card.
 *
 * The prompt + summary is a real button that opens the details dialog; the
 * action row sits outside it so no interactive element is nested. The picture
 * above keeps its own viewer button, which is why clicking the image does not
 * open the details dialog.
 */
function CardBody(props: {
  t: Translate
  generation: Generation
  retrying: boolean
  retryJob: RunningJob | undefined
  refining: boolean
  disabled: boolean
  onDelete: (id: string) => void
  onRetry: (generation: Generation) => void
  onRetryAll: (generation: Generation) => void
  onCancelJob: () => void
  onOpen: (generation: Generation, opener: Element | null) => void
  onDetails: (generation: Generation, opener: Element | null) => void
  onEdit: (generation: Generation) => void
  /** Shown in the summary only inside an expanded group. */
  versionLabel?: string
}): JSX.Element {
  const {
    t,
    generation,
    retrying,
    retryJob,
    refining: _refining,
    disabled,
    onDelete,
    onRetry,
    onRetryAll,
    onCancelJob,
    onOpen,
    onDetails,
    onEdit,
    versionLabel,
  } = props
  const asset = generation.asset
  const isImage = generation.kind === 'image'
  const failed = generation.status === 'failed'
  const waitUntil = retryWaitUntil(retryJob)
  const attempt = retryJob?.attempt
  const maxAttempts = retryJob?.maxAttempts
  const summary = cardMeta(generation, versionLabel)

  return (
    <div className="agnes__cardBody">
      <button
        type="button"
        className="agnes__cardBodyBtn"
        title={t('card.details')}
        onClick={(event) => onDetails(generation, event.currentTarget)}
      >
        {/* A span, not a <p>: the trigger is a <button>, whose content model is
            phrasing content. The stylesheet gives it the same block clamp. */}
        <span className="agnes__promptText">{generation.prompt}</span>
        <span className="agnes__meta">
          {summary.map((entry, position) => (
            <span className="agnes__metaEntry" key={`${entry}-${String(position)}`}>
              {position === 0 ? null : <span className="agnes__metaDot" aria-hidden="true" />}
              <span className={position === 0 ? 'agnes__metaModel' : undefined}>{entry}</span>
            </span>
          ))}
        </span>
        <span className="agnes__more" aria-hidden="true">
          {t('card.details')} ›
        </span>
      </button>

      {retrying ? (
        /* One progress surface per task: the stale failure text and its retry
           button give way to the retry's own state and one cancel action,
           because this card IS the attempt that is running. */
        <div className="agnes__cardActions">
          {attempt !== undefined && maxAttempts !== undefined && maxAttempts > 1 ? (
            <span className="agnes__attempts">{t('retry.attempt', { index: attempt, total: maxAttempts })}</span>
          ) : null}
          <span className="agnes__hint">{waitUntil === undefined ? t('hint.retrying') : t('retry.waitingHint')}</span>
          <span className="agnes__spacer" />
          <button type="button" className="agnes__open" onClick={onCancelJob}>
            {t('action.cancelJob')}
          </button>
        </div>
      ) : (
        <>
          {failed ? (
            <>
              <p className="agnes__failText">{generation.error ?? t('status.failed')}</p>
              {generation.retryable === true ? <span className="agnes__retryHint">{t('error.retryable')}</span> : null}
            </>
          ) : null}
          <div className="agnes__cardActions">
            {/* The viewer replaces the old new-window link for images only: a
                video already has a player in the card, and the lightbox is an
                image viewer. */}
            {asset !== undefined && isImage ? (
              <button type="button" className="agnes__open" onClick={(event) => onOpen(generation, event.currentTarget)}>
                <IconExpand />
                {t('gallery.open')}
              </button>
            ) : null}
            {asset !== undefined ? (
              <a
                className="agnes__iconBtn"
                href={asset.src}
                download={`agnes-${generation.id}${extensionFor(asset.mediaType)}`}
                aria-label={t('gallery.download')}
                title={t('gallery.download')}
              >
                <IconDownload />
              </a>
            ) : null}
            {!failed && isImage && asset !== undefined ? (
              // A finished picture can seed the next request; a finished video
              // cannot, because the API offers no way to feed a stored video
              // back in without a public URL.
              <button type="button" className="agnes__open" disabled={disabled} onClick={() => onEdit(generation)}>
                <IconSpark />
                {t('gallery.continueEditing')}
              </button>
            ) : null}
            {failed ? (
              // Any failure can be edited and resubmitted, including the ones
              // an unchanged retry would only reproduce.
              <button type="button" className="agnes__open" disabled={disabled} onClick={() => onEdit(generation)}>
                <IconSpark />
                {t('gallery.editFailed')}
              </button>
            ) : null}
            {failed && generation.retryable === true ? (
              <>
                <button type="button" className="agnes__open" disabled={disabled} onClick={() => onRetry(generation)}>
                  <IconReset />
                  {t('gallery.retry')}
                </button>
                {/* The free queue is full for minutes at a time, so a single
                    manual retry mostly lands in the same full queue. This one
                    hands the waiting loop to the Host instead. */}
                <button
                  type="button"
                  className="agnes__open"
                  disabled={disabled}
                  title={t('retry.retryAllHint')}
                  onClick={() => onRetryAll(generation)}
                >
                  <IconLoop />
                  {t('gallery.retryAll')}
                </button>
              </>
            ) : null}
            <span className="agnes__spacer" />
            <button
              type="button"
              className="agnes__iconBtn agnes__iconBtn--danger"
              disabled={disabled}
              aria-label={t('gallery.delete')}
              title={t('gallery.delete')}
              onClick={() => {
                if (confirmInBrowser(t('gallery.confirmDelete'))) onDelete(generation.id)
              }}
            >
              <IconTrash />
            </button>
          </div>
        </>
      )}
    </div>
  )
}

/**
 * The full record behind one card.
 *
 * Every field here is already in `Generation`; the dialog only decides what to
 * show. That is the point of the change: the card stays scannable, and the
 * parameters, timing, lineage and failure code remain available one click away.
 * The picture keeps its own viewer: the thumbnail opens the lightbox above the
 * dialog instead of navigating anywhere.
 */
function CardDetails(props: {
  t: Translate
  generation: Generation
  version: { index: number; total: number }
  expanded: boolean
  retrying: boolean
  retryJob: RunningJob | undefined
  refining: boolean
  disabled: boolean
  opener: Element | null
  onClose: () => void
  onOpen: (generation: Generation, opener: Element | null) => void
  onEdit: (generation: Generation) => void
  onDelete: (id: string) => void
  onRetry: (generation: Generation) => void
  onRetryAll: (generation: Generation) => void
  onCancelJob: (generation: Generation) => void
  onExpandAll: () => void
}): JSX.Element {
  const { t, generation, version, expanded, retrying, retryJob, disabled, opener, onClose, onOpen, onEdit, onDelete, onRetry, onRetryAll, onCancelJob, onExpandAll } = props
  const closeRef = useRef<HTMLButtonElement | null>(null)
  const [copied, setCopied] = useState(false)
  const asset = generation.asset
  const isImage = generation.kind === 'image'
  const failed = generation.status === 'failed'
  const waitUntil = retryWaitUntil(retryJob)
  const attempt = retryJob?.attempt
  const maxAttempts = retryJob?.maxAttempts
  const pixels = cardDimensions(generation)
  const references = generation.request?.references.length ?? 0
  const took = formatSeconds(generation.durationMs)

  // Land focus on the safe control, and return it to the card on close. The
  // lightbox uses the same convention, so a keyboard user is never dropped at
  // the top of the gallery.
  useEffect(() => {
    closeRef.current?.focus()
    return () => {
      if (opener instanceof HTMLElement && typeof opener.focus === 'function') opener.focus()
    }
  }, [opener])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      // The image viewer sits above this dialog and owns Escape while it is
      // open: closing both would drop the user two layers back for one key.
      if (document.querySelector('.agnes__lightbox') !== null) return
      event.preventDefault()
      onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [onClose])

  const copyPrompt = (): void => {
    const clipboard = typeof navigator === 'undefined' ? undefined : navigator.clipboard
    if (clipboard === undefined) return
    void clipboard
      .writeText(generation.prompt)
      .then(() => setCopied(true))
      .catch(() => setCopied(false))
  }

  const closeOnBackdrop = (event: ReactMouseEvent<HTMLDivElement>): void => {
    if (event.target === event.currentTarget) onClose()
  }

  return (
    <div className="agnes__detailsBackdrop" onClick={closeOnBackdrop}>
      <div className="agnes__detailsDialog" role="dialog" aria-modal="true" aria-label={t('detail.title')}>
        <header className="agnes__detailsHead">
          <span className="agnes__detailsTitle">{t('detail.title')}</span>
          <button
            ref={closeRef}
            type="button"
            className="agnes__detailsClose"
            aria-label={t('detail.close')}
            title={t('detail.close')}
            onClick={onClose}
          >
            <IconClose />
          </button>
        </header>

        <div className="agnes__detailsBody">
          <div className="agnes__detailsPreviewRow">
            {asset !== undefined ? (
              <button
                type="button"
                className="agnes__detailsThumbBtn"
                aria-label={t('gallery.viewer')}
                onClick={(event) => onOpen(generation, event.currentTarget)}
              >
                {isImage ? (
                  <img className="agnes__detailsThumb" src={asset.src} alt={generation.prompt.slice(0, 160)} />
                ) : (
                  <video className="agnes__detailsThumb" src={asset.src} muted preload="metadata" />
                )}
              </button>
            ) : (
              <span className="agnes__detailsThumb agnes__detailsThumb--empty">
                <IconAlert />
              </span>
            )}
            <div className="agnes__detailsPromptWrap">
              <p className="agnes__detailsPrompt">{generation.prompt}</p>
              <span className="agnes__detailsSub">
                {version.total > 1 ? t('detail.version', { index: version.index + 1, total: version.total }) : null}
                {retrying ? (
                  <>
                    {version.total > 1 ? ' · ' : null}
                    {attempt !== undefined && maxAttempts !== undefined && maxAttempts > 1
                      ? t('retry.attempt', { index: attempt, total: maxAttempts })
                      : t('hint.retrying')}
                  </>
                ) : null}
              </span>
              <button type="button" className="agnes__detailsCopy" onClick={copyPrompt}>
                {copied ? t('detail.copied') : t('detail.copyPrompt')}
              </button>
            </div>
          </div>

          <div>
            <div className="agnes__detailsSection">{t('detail.params')}</div>
            <dl className="agnes__detailsGrid">
              <DetailRow label={t('detail.model')} value={generation.model} />
              <DetailRow label={t('detail.provider')} value={generation.providerLabel ?? generation.provider} />
              <DetailRow label={t('detail.kind')} value={isImage ? t('tab.image') : t('tab.video')} />
              <DetailRow label={t('detail.size')} value={paramValue(generation, 'size')} />
              <DetailRow label={t('detail.ratio')} value={paramValue(generation, 'ratio')} />
              <DetailRow label={t('detail.pixels')} value={pixels} />
              <DetailRow label={t('detail.duration')} value={paramValue(generation, 'seconds')} />
              <DetailRow label={t('detail.references')} value={references === 0 ? undefined : String(references)} />
              <DetailRow label={t('detail.seed')} value={paramValue(generation, 'seed')} />
              <DetailRow
                label={t('detail.attempts')}
                value={generation.attempts === undefined || generation.attempts <= 1 ? undefined : String(generation.attempts)}
              />
            </dl>
          </div>

          <div>
            <div className="agnes__detailsSection">{t('detail.record')}</div>
            <dl className="agnes__detailsGrid">
              <DetailRow label={t('detail.took')} value={took === '' ? undefined : t('detail.seconds', { seconds: took })} />
              <DetailRow label={t('detail.createdAt')} value={formatTimestamp(generation.createdAt)} />
              <DetailRow label={t('detail.recordId')} value={generation.id} />
              <DetailRow
                label={t('detail.derivedFrom')}
                value={generation.derivedFrom === undefined ? undefined : generation.derivedFrom.slice(0, 8)}
              />
              <DetailRow label={t('detail.upstreamId')} value={generation.upstreamId} />
              <DetailRow label={t('detail.errorCode')} value={generation.errorCode} />
            </dl>
          </div>

          {failed ? <p className="agnes__detailsError">{generation.error ?? t('status.failed')}</p> : null}

          {retrying && waitUntil !== undefined ? (
            <p className="agnes__detailsError">
              <RetryCountdown t={t} until={waitUntil} />
            </p>
          ) : null}

          {version.total > 1 && !expanded ? (
            <button type="button" className="agnes__detailsExpand" onClick={onExpandAll}>
              <IconLayers />
              {t('detail.expandAll')}
            </button>
          ) : null}
        </div>

        <footer className="agnes__detailsFoot">
          {asset !== undefined && isImage ? (
            <button type="button" className="agnes__open" onClick={(event) => onOpen(generation, event.currentTarget)}>
              <IconExpand />
              {t('gallery.open')}
            </button>
          ) : null}
          {asset !== undefined ? (
            <a
              className="agnes__open"
              href={asset.src}
              download={`agnes-${generation.id}${extensionFor(asset.mediaType)}`}
            >
              <IconDownload />
              {t('gallery.download')}
            </a>
          ) : null}
          {!failed && isImage && asset !== undefined ? (
            <button type="button" className="agnes__open" disabled={disabled} onClick={() => onEdit(generation)}>
              <IconSpark />
              {t('gallery.continueEditing')}
            </button>
          ) : null}
          {failed ? (
            <button type="button" className="agnes__open" disabled={disabled} onClick={() => onEdit(generation)}>
              <IconSpark />
              {t('gallery.editFailed')}
            </button>
          ) : null}
          {failed && generation.retryable === true ? (
            <>
              <button type="button" className="agnes__open" disabled={disabled} onClick={() => onRetry(generation)}>
                <IconReset />
                {t('gallery.retry')}
              </button>
              <button type="button" className="agnes__open" disabled={disabled} onClick={() => onRetryAll(generation)}>
                <IconLoop />
                {t('gallery.retryAll')}
              </button>
            </>
          ) : null}
          {retrying ? (
            <button type="button" className="agnes__open" onClick={() => onCancelJob(generation)}>
              {t('action.cancelJob')}
            </button>
          ) : null}
          <span className="agnes__spacer" />
          <button
            type="button"
            className="agnes__iconBtn agnes__iconBtn--danger"
            disabled={disabled}
            aria-label={t('gallery.delete')}
            title={t('gallery.delete')}
            onClick={() => {
              if (confirmInBrowser(t('gallery.confirmDelete'))) {
                onDelete(generation.id)
                onClose()
              }
            }}
          >
            <IconTrash />
          </button>
          <button type="button" className="agnes__detailsDone" onClick={onClose}>
            {t('detail.close')}
          </button>
        </footer>
      </div>
    </div>
  )
}


/**
 * One gallery card in multi-select mode.
 *
 * The whole card is a single `role="checkbox"` button on purpose: entering the
 * mode turns the gallery into a pick surface, so the per-card actions are NOT
 * rendered underneath it. A transparent overlay would leave "delete" and
 * "continue editing" reachable by keyboard and one stray click away, which is
 * exactly how a bulk delete surprises the user.
 *
 * A pile (`count > 1`) is one card that selects its WHOLE lineage: the card is
 * what the user sees, so the checkbox has to mean "this card". Expanding the
 * chain first is how a single version is picked.
 */
function SelectCard(props: {
  t: Translate
  generation: Generation
  /** How many records this one card stands for (a pile is its whole lineage). */
  count: number
  picked: boolean
  /** Some, but not all, of this card's records are selected. */
  partial: boolean
  onToggle: () => void
}): JSX.Element {
  const { t, generation, count, picked, partial, onToggle } = props
  const asset = generation.asset
  const label = count > 1 ? t('gallery.pickStack', { count }) : t('gallery.pick')
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={picked ? true : partial ? 'mixed' : false}
      aria-label={`${label}：${generation.prompt.slice(0, 80)}`}
      className={`agnes__card agnes__card--select${picked ? ' agnes__card--picked' : ''}${partial ? ' agnes__card--partial' : ''}`}
      onClick={onToggle}
    >
      <span className="agnes__pickMark" aria-hidden="true">
        {picked ? <IconCheck /> : partial ? <span className="agnes__pickDash" /> : null}
      </span>
      <span className="agnes__thumbFrame">
        {asset !== undefined && generation.kind === 'image' ? (
          <img
            className="agnes__thumb"
            src={asset.src}
            alt={generation.prompt.slice(0, 160)}
            loading="lazy"
            decoding="async"
            draggable={false}
          />
        ) : asset !== undefined ? (
          <video className="agnes__thumb agnes__thumb--contain" src={asset.src} muted preload="metadata" />
        ) : (
          <span className="agnes__thumbEmpty">
            <IconAlert />
          </span>
        )}
        {count > 1 ? (
          <span className="agnes__pickCount">
            <IconLayers />
            {count}
          </span>
        ) : null}
      </span>
      <span className="agnes__cardBody">
        <span className="agnes__promptText">{generation.prompt}</span>
        <span className="agnes__facts">
          <span className="agnes__fact">{generation.model}</span>
          {count > 1 ? <span className="agnes__fact">{t('gallery.pickStackCount', { count })}</span> : null}
        </span>
      </span>
    </button>
  )
}

/** One gallery card: the ordinary, unstacked rendering of a single record. */
function GenerationCard(props: {
  t: Translate
  generation: Generation
  /** Whether the Host is retrying THIS record right now. */
  retrying: boolean
  /**
   * The running job replacing this record, when there is one.
   *
   * Needed for continuous retry, which reports its own attempt number and the
   * time of the next try: without it the card can only say "retrying" for
   * minutes with nothing changing, which is the exact experience that made users
   * click retry again and again.
   */
  retryJob?: RunningJob
  /** Whether the composer is currently editing from THIS record. */
  refining: boolean
  onDelete: (id: string) => void
  onRetry: (generation: Generation) => void
  onCancelJob: () => void
  onOpen: (generation: Generation, opener: Element | null) => void
  /** Open the full record (the card's prompt + summary is the trigger). */
  onDetails: (generation: Generation, opener: Element | null) => void
  /** Load this record back into the composer (continue editing / edit & retry). */
  onEdit: (generation: Generation) => void
  /** Start the Host-owned continuous retry loop for this record. */
  onRetryAll: (generation: Generation) => void
  disabled: boolean
  /** Optional corner control, used by the expanded first card's 收起 pill. */
  chrome?: ReactNode
  /** Shown in the summary only inside an expanded group. */
  versionLabel?: string
}): JSX.Element {
  const { t, generation, retrying, retryJob, refining, chrome, versionLabel } = props
  return (
    <article className={cardClassName(generation, retrying, refining)}>
      <CardMedia
        t={t}
        generation={generation}
        retrying={retrying}
        retryJob={retryJob}
        eager={false}
        onOpen={props.onOpen}
        {...(chrome === undefined ? {} : { chrome })}
      />
      <CardBody
        t={t}
        generation={generation}
        retrying={retrying}
        retryJob={retryJob}
        refining={refining}
        disabled={props.disabled}
        onDelete={props.onDelete}
        onRetry={props.onRetry}
        onRetryAll={props.onRetryAll}
        onCancelJob={props.onCancelJob}
        onOpen={props.onOpen}
        onDetails={props.onDetails}
        onEdit={props.onEdit}
        {...(versionLabel === undefined ? {} : { versionLabel })}
      />
    </article>
  )
}

// ---------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------

/** The studio page. */
export function StudioPage({ api, locale, t }: StudioPageProps): JSX.Element {
  // Re-render on language change; the revision value itself is not read.
  useLocaleRevision(locale)
  const [tab, setTab] = useState<Tab>('image')
  const [state, setState] = useState<StudioState | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<{ message: string; retryable: boolean; recordId?: string } | null>(null)
  const [filter, setFilter] = useState<Filter>('all')
  const [imageDraft, setImageDraft] = useState<ImageDraft>(initialImageDraft)
  const [videoDraft, setVideoDraft] = useState<VideoDraft>(initialVideoDraft)
  /**
   * The settled record the composer is currently editing from, if any.
   *
   * Not a mode of the gallery: the source record stays exactly where it is. For
   * a finished picture the next request is seeded with these bytes, and for a
   * failure only the prompt and parameters come back, because a failed
   * generation produced no artifact to seed anything with.
   */
  const [refineSource, setRefineSource] = useState<Generation | null>(null)
  /**
   * Which lineages the user expanded, keyed by the chain HEAD's record id.
   *
   * Keyed by head rather than by root: a chain's head changes every time a new
   * version settles, and the expansion is about the CARD the user was looking
   * at. Holding it in page state (not per card) is what keeps an expanded chain
   * expanded across the Host polls that rewrite every record object.
   */
  const [expandedChains, setExpandedChains] = useState<ReadonlySet<string>>(() => new Set<string>())
  /**
   * The record whose details dialog is open, if any.
   *
   * Only the id is stored: the Host poll rewrites every record object, so the
   * dialog must read the live record rather than a snapshot captured at click
   * time. `rootId`/`index`/`total` describe the lineage for the "expand all"
   * action and the version line, and survive the same rewrites because they are
   * derived from the chain, not from the record object.
   */
  const [details, setDetails] = useState<{ id: string; opener: Element | null; rootId?: string; index: number; total: number } | null>(null)
  /**
   * Whether the left composer column is collapsed.
   *
   * A view preference, persisted per browser so it survives re-opening the
   * panel: someone who works mostly in the gallery should not have to re-collapse
   * the form on every visit. Read lazily (localStorage can throw in private mode).
   */
  const [composerCollapsed, setComposerCollapsed] = useState<boolean>(() => readComposerCollapsed())
  const toggleComposer = useCallback(() => {
    setComposerCollapsed((current) => {
      const next = !current
      writeComposerCollapsed(next)
      return next
    })
  }, [])
  /**
   * Whether the gallery is in multi-select mode ("select then delete").
   *
   * The old global delete was all-or-nothing. This mode makes the same button
   * open a pick surface instead, so the user deletes exactly the cards they
   * point at. Selection is a set of record IDs rather than card indices: a
   * pile stands for several records, and records can be evicted or arrive while
   * the mode is open.
   */
  const [selecting, setSelecting] = useState(false)
  /** The record ids currently picked, across filter tabs. */
  const [picked, setPicked] = useState<ReadonlySet<string>>(() => new Set<string>())
  /** The finished picture the current edit is based on, when the source has one. */
  const refineSeed =
    refineSource !== null && refineSource.kind === 'image' && refineSource.asset !== undefined ? refineSource : undefined
  /**
   * Which generation the viewer shows, by id rather than by object.
   *
   * The Host owns the records, so every state refresh hands back freshly parsed
   * objects. Holding the id keeps the viewer open across those refreshes — which
   * matters because a generation finishing in the background rewrites the whole
   * list — while a record that actually disappeared closes the viewer instead of
   * leaving it on a stale picture.
   */
  const [viewingId, setViewingId] = useState<string | null>(null)
  // The last submitted request, so the error line's retry can resend it.
  const lastRequest = useRef<GenerationRequest | null>(null)
  /** The element that opened the viewer, so closing can return focus to it. */
  const openerRef = useRef<Element | null>(null)
  const mounted = useRef(true)
  /** The in-flight first-load request, aborted when a retry replaces it. */
  const loadAbort = useRef<AbortController | null>(null)

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  /** Read the state without the model-catalog probe (that costs an upstream call). */
  const refresh = useCallback(async () => {
    const next = await api.state()
    if (mounted.current) {
      setState(next)
      setLoadError(null)
    }
    return next
  }, [api])

  /**
   * Load the local state first, then probe the upstream catalog in the background.
   *
   * The probe is an upstream HTTP call (with a 30 s ceiling) and the first paint
   * used to wait for it: opening the panel on a slow or unreachable network
   * showed the loading skeleton for the whole timeout even though the local
   * history and configuration were ready immediately. The catalog probe only
   * feeds a status hint, so it is fired separately and its result is merged in
   * when it arrives; a failed probe never blocks the panel.
   *
   * Exposed as a callback so the error state can retry the SAME load: a single
   * failed first request used to be a dead end (no retry affordance, and the
   * polling interval only starts once something is running).
   */
  const initialLoad = useCallback(() => {
    const controller = new AbortController()
    loadAbort.current?.abort()
    loadAbort.current = controller
    setLoadError(null)
    api
      .state({ signal: controller.signal })
      .then((next) => {
        if (mounted.current && !controller.signal.aborted) setState(next)
      })
      .catch((cause: unknown) => {
        if (mounted.current && !controller.signal.aborted) setLoadError(messageFor(t, cause))
      })
    // Fire-and-forget: the probe must never delay, fail, or blank the first paint.
    void api
      .state({ probeModels: true, signal: controller.signal })
      .then((probed) => {
        if (!mounted.current || controller.signal.aborted) return
        // Merge, never replace: the fast answer may already include a running
        // job that started while the probe was out.
        setState((current) =>
          current === null
            ? probed
            : {
                ...current,
                upstreamModels: probed.upstreamModels,
                ...(probed.upstreamModelsError === undefined ? {} : { upstreamModelsError: probed.upstreamModelsError }),
              },
        )
      })
      .catch(() => {
        // The hint is advisory; the panel already rendered without it.
      })
    return controller
  }, [api, t])

  useEffect(() => {
    const controller = initialLoad()
    return () => controller.abort()
  }, [initialLoad])

  /**
   * Keep polling while the Host has work in flight.
   *
   * This is the whole point of Host-owned jobs: the panel is a VIEW of remote
   * work, so coming back after switching away must show what is still running.
   * Polling only runs while there is something to observe — an idle panel costs
   * nothing — and stops as soon as the last job settles, whose stored record
   * arrives in the same response.
   */
  const running = state?.running ?? []
  const hasRunning = running.length > 0
  useEffect(() => {
    if (!hasRunning) return
    let cancelled = false
    // One poll at a time. Two overlapping responses can land out of order and an
    // older snapshot would then overwrite a newer one (a cancelled job would
    // reappear, a settled card would flip back to "running"). Skipping a tick
    // while one is in flight is enough: the next tick still converges.
    let inFlight = false
    const tick = (): void => {
      if (cancelled || inFlight) return
      inFlight = true
      void refresh()
        .catch(() => {
          // A transient poll failure keeps the last known state; the next tick
          // retries, and the records are still on the Host either way.
        })
        .finally(() => {
          inFlight = false
        })
    }
    const timer = setInterval(tick, POLL_MS)
    return () => {
      cancelled = true
      clearInterval(timer)
    }
  }, [hasRunning, refresh])

  /**
   * Submit one generation and let the Host run it in the background.
   *
   * Deliberately not awaited to completion: the Host answers as soon as the job
   * is registered, and the panel learns the outcome by polling. That is what
   * makes the work survive the user leaving the studio.
   */
  const run = useCallback(
    async (request: GenerationRequest, onAccepted?: () => void) => {
      lastRequest.current = request
      setSubmitting(true)
      setError(null)
      try {
        const next = await api.start(request)
        if (!mounted.current) return
        setState(next)
        onAccepted?.()
      } catch (cause) {
        if (!mounted.current) return
        const recordId = cause instanceof ActionError ? cause.details['recordId'] : undefined
        setError({
          message: messageFor(t, cause),
          retryable: isRetryable(cause),
          ...(typeof recordId === 'string' ? { recordId } : {}),
        })
      } finally {
        if (mounted.current) setSubmitting(false)
      }
    },
    [api, t],
  )

  /** Retry one stored failure from its own stored request. */
  const retryRecord = useCallback(
    async (generation: Generation) => {
      setSubmitting(true)
      setError(null)
      try {
        const next = await api.retry(generation.id)
        if (!mounted.current) return
        setState(next)
      } catch (cause) {
        if (!mounted.current) return
        setError({ message: messageFor(t, cause), retryable: false })
      } finally {
        if (mounted.current) setSubmitting(false)
      }
    },
    [api, t],
  )

  /**
   * Retry one stored failure with the Host's continuous loop.
   *
   * The difference from a plain retry is only the flag: the Host keeps waiting
   * out a full queue on its own schedule, so the user does not have to keep
   * clicking (and does not have to stay on the panel either).
   */
  const retryRecordAll = useCallback(
    async (generation: Generation) => {
      setSubmitting(true)
      setError(null)
      try {
        const next = await api.retry(generation.id, { retryAll: true })
        if (!mounted.current) return
        setState(next)
      } catch (cause) {
        if (!mounted.current) return
        setError({ message: messageFor(t, cause), retryable: false })
      } finally {
        if (mounted.current) setSubmitting(false)
      }
    },
    [api, t],
  )

  /**
   * Load one settled result back into the composer.
   *
   * This is the entry point for BOTH outcomes. A finished picture is seeded into
   * the next request as its reference image; a failure has no artifact, so only
   * its prompt and parameters are restored for adjustment. Submitting always
   * creates a NEW record: the original stays in the gallery as the before half of
   * the pair, and reusing the record id would make an edit look like a retry.
   */
  const beginRefine = useCallback((generation: Generation) => {
    setError(null)
    setTab(generation.kind)
    setRefineSource(generation)
    // Rebuild against the LIVE catalog: the record may name a model that a
    // settings change has since removed, and the form must fall back cleanly.
    const catalog = state?.models ?? BUILTIN_MODELS
    if (generation.kind === 'image') setImageDraft(imageDraftFrom(generation, catalog))
    else setVideoDraft(videoDraftFrom(generation, catalog))
  }, [state?.models])

  /** Cancel one running job. */
  const cancelJob = useCallback(
    async (id: string) => {
      try {
        const next = await api.cancel(id)
        if (mounted.current) setState(next)
      } catch (cause) {
        if (mounted.current) setError({ message: messageFor(t, cause), retryable: false })
      }
    },
    [api, t],
  )

  /**
   * The catalog this page renders, taken from the Host's live state.
   *
   * The shipped table is only the pre-load default: the plugin's models are
   * configurable in DSH settings, so the panel must never render a compiled-in
   * list once the Host has answered. An EMPTY array is treated as "not
   * reported" — the Host normalizes an empty catalog to the shipped one, so a
   * real answer is never empty, and an older Host omits the field entirely.
   */
  const catalog = state !== null && state.models.length > 0 ? state.models : BUILTIN_MODELS

  /** Submit the image form. */
  const submitImage = useCallback(() => {
    const prompt = imageDraft.prompt.trim()
    if (prompt === '') {
      setError({ message: t('form.needPrompt'), retryable: false })
      return
    }
    const references: MediaReference[] = imageDraft.references
      .map((url) => url.trim())
      .filter((url) => url !== '')
      .map((url) => ({ url, kind: 'image' as const }))
    // The result being edited goes first: the image-to-image contract treats the
    // input array as "the picture to transform", and this is the one on screen.
    if (refineSeed !== undefined) references.unshift({ kind: 'image', generationId: refineSeed.id })
    const spec = modelByOption(catalog.filter((model) => model.kind === 'image'), imageDraft.model)
    if (spec === undefined) {
      setError({ message: t('form.noModel'), retryable: false })
      return
    }
    void run(
      {
        kind: 'image',
        prompt,
        model: spec.id,
        ...(spec.providerId === undefined ? {} : { provider: spec.providerId }),
        size: imageDraft.size,
        ratio: imageDraft.ratio,
        references,
      },
      () => setRefineSource(null),
    )
  }, [catalog, imageDraft, refineSeed, run, t])

  /** Submit the video form. */
  const submitVideo = useCallback(() => {
    const prompt = videoDraft.prompt.trim()
    if (prompt === '') {
      setError({ message: t('form.needPrompt'), retryable: false })
      return
    }
    const references: MediaReference[] = []
    let firstFrame: string | undefined
    let lastFrame: string | undefined
    if (videoDraft.mode === 'keyframe') {
      // Frames keep their named slots: folding them into `references` loses the
      // distinction and starts the shot on the wrong picture.
      firstFrame = videoDraft.firstFrame.trim() === '' ? undefined : videoDraft.firstFrame.trim()
      lastFrame = videoDraft.lastFrame.trim() === '' ? undefined : videoDraft.lastFrame.trim()
      if (firstFrame === undefined && lastFrame === undefined) {
        setError({ message: t('form.needKeyframe'), retryable: false })
        return
      }
    }
    if (videoDraft.mode === 'image') {
      firstFrame = videoDraft.firstFrame.trim() === '' ? undefined : videoDraft.firstFrame.trim()
      for (const url of videoDraft.references) {
        if (url.trim() !== '') references.push({ url: url.trim(), kind: 'image' })
      }
      if (firstFrame === undefined && references.length === 0) {
        setError({ message: t('form.needReference'), retryable: false })
        return
      }
    }
    if (videoDraft.mode === 'reference') {
      for (const url of videoDraft.references) {
        if (url.trim() !== '') references.push({ url: url.trim(), kind: 'image' })
      }
      if (references.length === 0) {
        setError({ message: t('form.needReference'), retryable: false })
        return
      }
    }
    const seed = videoDraft.seed.trim() === '' ? undefined : Number(videoDraft.seed)
    const spec = modelByOption(catalog.filter((model) => model.kind === 'video'), videoDraft.model)
    if (spec === undefined) {
      setError({ message: t('form.noModel'), retryable: false })
      return
    }
    void run(
      {
        kind: 'video',
        prompt,
        model: spec.id,
        ...(spec.providerId === undefined ? {} : { provider: spec.providerId }),
        mode: videoDraft.mode,
        size: videoDraft.size,
        ratio: videoDraft.ratio,
        seconds: videoDraft.seconds,
        references,
        ...(firstFrame === undefined ? {} : { firstFrame }),
        ...(lastFrame === undefined ? {} : { lastFrame }),
        ...(seed === undefined || !Number.isInteger(seed) ? {} : { seed }),
      },
      () => setRefineSource(null),
    )
  }, [catalog, run, t, videoDraft])

  const deleteOne = useCallback(
    async (id: string) => {
      try {
        setState(await api.remove(id))
        // The editor must not keep pointing at a record that no longer exists.
        setRefineSource((current) => (current?.id === id ? null : current))
      } catch (cause) {
        setError({ message: messageFor(t, cause), retryable: false })
      }
    },
    [api, t],
  )

  const imageModels = useMemo(() => modelsFor(catalog, 'image'), [catalog])
  const videoModels = useMemo(() => modelsFor(catalog, 'video'), [catalog])

  /** The selected models' specs, which narrow the available controls. */
  const imageModel = useMemo(() => modelByOption(imageModels, imageDraft.model), [imageModels, imageDraft.model])
  const videoModel = useMemo(() => modelByOption(videoModels, videoDraft.model), [videoModels, videoDraft.model])

  /**
   * Keep the drafts legal against the live catalog.
   *
   * This runs after the first state answer and after a settings save removes or
   * reorders models: an id or a size the current model no longer declares would
   * otherwise be sent and refused, and the user would see a validation error for
   * a value they never picked.
   */
  useEffect(() => {
    if (imageModels.length === 0) return
    setImageDraft((draft) => {
      const spec = modelByOption(imageModels, draft.model) ?? imageModels[0]
      if (spec === undefined) return draft
      const size = spec.sizes.includes(draft.size) ? draft.size : preferredOption(spec.sizes, ['1K'])
      const ratio = spec.ratios.includes(draft.ratio) ? draft.ratio : preferredOption(spec.ratios, ['1:1'])
      if (modelOption(spec) === draft.model && size === draft.size && ratio === draft.ratio) return draft
      return { ...draft, model: modelOption(spec), size, ratio }
    })
  }, [imageModels])

  useEffect(() => {
    if (videoModels.length === 0) return
    setVideoDraft((draft) => {
      const spec = modelByOption(videoModels, draft.model) ?? videoModels[0]
      if (spec === undefined) return draft
      const size = spec.sizes.includes(draft.size) ? draft.size : preferredOption(spec.sizes, ['720P'])
      const ratio = spec.ratios.includes(draft.ratio) ? draft.ratio : preferredOption(spec.ratios, ['16:9'])
      const mode = spec.modes.includes(draft.mode) ? draft.mode : preferredOption(spec.modes, ['text'])
      const seconds = spec.seconds.includes(draft.seconds) ? draft.seconds : preferredSeconds(spec.seconds, [5])
      if (modelOption(spec) === draft.model && size === draft.size && ratio === draft.ratio && mode === draft.mode && seconds === draft.seconds) return draft
      return { ...draft, model: modelOption(spec), size, ratio, mode, seconds }
    })
  }, [videoModels])

  const generations = state?.generations ?? []
  const filtered = useMemo(
    () => (filter === 'all' ? generations : generations.filter((generation) => generation.kind === filter)),
    [filter, generations],
  )
  /**
   * The gallery as lineages, filtered by capability.
   *
   * Built from the FILTERED list so a chain cannot straddle the filter tabs: an
   * image chain and a video chain never share a root, since a continuation of a
   * video result is impossible (the API has no way to feed a stored video back).
   */
  const chains = useMemo(() => chainsOf(filtered), [filtered])
  const imageCount = generations.filter((generation) => generation.kind === 'image').length
  const videoCount = generations.length - imageCount
  // A running job blocks a second submit: the upstream video queue is shared and
  // deepening it is the one thing the panel can guarantee it does not do. Leaving
  // the studio does NOT clear this, because the job is still real.
  const disabled = submitting || running.length > 0

  /**
   * The picked ids that still exist.
   *
   * Resolved against the live list rather than trusted: a record can be evicted
   * by a new generation while the mode is open, and a count that included it
   * would promise a deletion the confirmation cannot carry out.
   */
  const pickedIds = useMemo(
    () => generations.filter((generation) => picked.has(generation.id)).map((generation) => generation.id),
    [generations, picked],
  )
  const enterSelection = useCallback(() => {
    // The viewer would sit above the pick surface, so entering the mode closes
    // it first: "select then delete" is not something a single open card can
    // offer, and a modal that hides the thing being picked is a trap.
    setViewingId(null)
    // The details dialog is a modal too; leaving it up would hide the pick
    // surface the mode is about to turn the gallery into.
    setDetails(null)
    setPicked(new Set())
    setSelecting(true)
  }, [])
  const exitSelection = useCallback(() => {
    setSelecting(false)
    setPicked(new Set())
  }, [])
  /** Toggle every given id together: one card can stand for a whole lineage. */
  const togglePicked = useCallback((ids: readonly string[]) => {
    setPicked((current) => {
      const next = new Set(current)
      const all = ids.every((id) => next.has(id))
      for (const id of ids) {
        if (all) next.delete(id)
        else next.add(id)
      }
      return next
    })
  }, [])
  /** Select every record currently visible under the active filter. */
  const selectAllVisible = useCallback(() => {
    setPicked(new Set(filtered.map((generation) => generation.id)))
  }, [filtered])
  const selectNone = useCallback(() => setPicked(new Set()), [])
  /**
   * Delete the selection in ONE Host call.
   *
   * The Host writes the index once for the whole batch, so a mid-way failure
   * cannot leave the gallery showing half of what the user confirmed.
   */
  const removeSelected = useCallback(async () => {
    const ids = generations.filter((generation) => picked.has(generation.id)).map((generation) => generation.id)
    if (ids.length === 0) return
    if (!confirmInBrowser(t('gallery.confirmRemoveSelected', { count: ids.length }))) return
    try {
      setState(await api.removeMany(ids))
      const removed = new Set(ids)
      setSelecting(false)
      setPicked(new Set())
      // A deleted record must not keep seeding the next edit or stay in the
      // viewer; both hold ids, so the deletion has to reach them explicitly.
      setRefineSource((current) => (current !== null && removed.has(current.id) ? null : current))
      setViewingId((current) => (current !== null && removed.has(current) ? null : current))
    } catch (cause) {
      setError({ message: messageFor(t, cause), retryable: false })
    }
  }, [api, generations, picked, t])

  // Escape leaves the mode. The pick surface changes what a click means, so it
  // needs the same one-key way out a dialog would have.
  useEffect(() => {
    if (!selecting) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      setSelecting(false)
      setPicked(new Set())
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [selecting])

  /**
   * Retries do not add a card.
   *
   * A retry reuses the failed record's id, and the Host reports it as a running
   * job whose `retryOf` names the record it will replace. Rendering the usual
   * placeholder for it showed one task twice — a new skeleton card that only
   * "merged" into the failed one when the attempt settled — so the record's own
   * card carries the progress state instead. Only a job with no record to
   * replace, i.e. a fresh generation, still gets a placeholder of its own.
   */
  const retryingRecordIds = new Set<string>()
  const retryJobs = new Map<string, RunningJob>()
  for (const job of running) {
    if (job.retryOf !== undefined) {
      retryingRecordIds.add(job.retryOf)
      // The retry's own progress (which attempt, when the next one starts) is
      // what turns a silent wait into something the card can report.
      retryJobs.set(job.retryOf, job)
    }
  }
  /** Jobs that are not a retry, i.e. work with no card of its own yet. */
  const pendingJobs = running.filter((job) => job.retryOf === undefined)
  /**
   * Chain heads that a new version is being generated from right now.
   *
   * The job reports `derivedFrom` (the record it continues), which is the same
   * link the settled record will carry. Matching on the head is enough: an edit
   * always continues the version the user was looking at.
   */
  const pendingSources: string[] = []
  for (const job of pendingJobs) {
    if (job.derivedFrom !== undefined) pendingSources.push(job.derivedFrom)
  }
  const placeholders = pendingJobs.filter((job) => filter === 'all' || job.kind === filter)

  /** The image records the viewer can step through, in gallery order. */
  const viewable = useMemo(
    () => generations.filter((generation) => generation.kind === 'image' && generation.asset !== undefined),
    [generations],
  )
  const viewingIndex = useMemo(
    () => (viewingId === null ? -1 : viewable.findIndex((generation) => generation.id === viewingId)),
    [viewable, viewingId],
  )
  const viewing = viewingIndex === -1 ? undefined : viewable[viewingIndex]
  const closeViewer = useCallback(() => {
    setViewingId(null)
    // Return focus to the control that opened the viewer, so closing does not
    // drop a keyboard user back at the top of the document.
    //
    // The opener is taken from the click event rather than from
    // `document.activeElement`: a programmatic `.click()` (which is how the
    // browser check and any automation drive this) does not move focus, so
    // `activeElement` would be `<body>` and focus would be lost.
    const opener = openerRef.current
    openerRef.current = null
    if (opener instanceof HTMLElement && typeof opener.focus === 'function') opener.focus()
  }, [])
  const openViewer = useCallback((generation: Generation, opener: Element | null) => {
    openerRef.current = opener
    setViewingId(generation.id)
  }, [])
  const stepViewer = useCallback(
    (delta: number) => {
      if (viewingIndex === -1 || viewable.length < 2) return
      const next = viewable[(viewingIndex + delta + viewable.length) % viewable.length]
      if (next !== undefined) setViewingId(next.id)
    },
    [viewable, viewingIndex],
  )

  /**
   * Open the details dialog for one record.
   *
   * The chain position is resolved from the live gallery order so the dialog can
   * say "版本 2 / 3" and offer "展开全部版本" without every card having to pass
   * a context object down.
   */
  const openDetails = useCallback(
    (generation: Generation, opener: Element | null) => {
      const chain = chains.find((entry) => entry.members.some((member) => member.id === generation.id))
      const position = chain?.members.findIndex((member) => member.id === generation.id) ?? 0
      setDetails({
        id: generation.id,
        opener,
        index: position < 0 ? 0 : position,
        total: chain?.members.length ?? 1,
        ...(chain === undefined ? {} : { rootId: chain.rootId }),
      })
    },
    [chains],
  )
  const closeDetails = useCallback(() => setDetails(null), [])
  /** The live record behind the dialog; a deleted/evicted one closes the dialog. */
  const detailRecord = details === null ? undefined : generations.find((generation) => generation.id === details.id)
  useEffect(() => {
    if (details !== null && detailRecord === undefined) setDetails(null)
  }, [details, detailRecord])
  const expandDetailsChain = useCallback(() => {
    const rootId = details?.rootId
    if (rootId === undefined) {
      setDetails(null)
      return
    }
    setExpandedChains((current) => {
      const updated = new Set(current)
      updated.add(rootId)
      return updated
    })
    setDetails(null)
  }, [details])

  // A record can vanish under the viewer (deleted here, evicted by the history
  // cap, cleared from another window). Leaving the overlay up would show a
  // picture the Host no longer serves.
  useEffect(() => {
    if (viewingId !== null && state !== null && viewing === undefined) setViewingId(null)
  }, [state, viewing, viewingId])

  const imageDimension = expectedDimensions('image', imageDraft.size, imageDraft.ratio)
  const videoDimension = expectedDimensions('video', videoDraft.size, videoDraft.ratio)

  const imageSizeOptions: Option<ImageSize>[] = (imageModel?.sizes ?? IMAGE_SIZES).map((size) => ({ value: size, label: size }))
  const imageRatioOptions: Option<ImageRatio>[] = (imageModel?.ratios ?? IMAGE_RATIOS).map((ratio) => ({ value: ratio, label: ratio }))
  const videoSizeOptions: Option<VideoSize>[] = (videoModel?.sizes ?? VIDEO_SIZES).map((size) => ({ value: size, label: size }))
  const videoRatioOptions: Option<VideoRatio>[] = (videoModel?.ratios ?? VIDEO_RATIOS).map((ratio) => ({ value: ratio, label: ratio }))
  const videoSecondsOptions: Option<string>[] = (videoModel?.seconds ?? VIDEO_SECONDS).map((seconds) => ({ value: String(seconds), label: `${String(seconds)}s` }))
  const videoModeOptions: Option<VideoMode>[] = (videoModel?.modes ?? VIDEO_MODES).map((mode) => ({
    value: mode,
    label: modeLabel(t, mode),
  }))

  /** The status pill: configuration state in one glance, detail on hover. */
  const status: { text: string; title: string; tone: 'ok' | 'off' | 'loading' } =
    state === null
      ? { text: t('status.loading'), title: t('status.loading'), tone: 'loading' }
      : state.configured
        ? {
            text: `${t('status.ready')}${state.upstreamModels.length > 0 ? ` · ${t('status.models', { count: state.upstreamModels.length })}` : ''}`,
            title:
              state.keySource === 'credential'
                ? t('config.source.credential')
                : state.keySource === 'environment'
                  ? t('config.source.environment')
                  : t('config.source.none'),
            tone: 'ok',
          }
        : { text: t('status.notConfigured'), title: t('config.body'), tone: 'off' }

  const examples = tab === 'image' ? [t('example.image.1'), t('example.image.2'), t('example.image.3')] : [t('example.video.1'), t('example.video.2'), t('example.video.3')]

  return (
    <div className="agnes">
      <StudioStyles />

      <header className="agnes__header">
        <span className="agnes__brandMark" aria-hidden="true">
          <BrandGlyph />
        </span>
        <span className="agnes__head">
          <h1 className="agnes__title">{t('title')}</h1>
          <p className="agnes__subtitle">{t('subtitle')}</p>
        </span>
        <span
          className={`agnes__status${status.tone === 'ok' ? '' : status.tone === 'off' ? ' agnes__status--off' : ' agnes__status--loading'}`}
          title={status.title}
        >
          <span className="agnes__statusDot" aria-hidden="true" />
          {status.text}
        </span>
      </header>

      {state !== null && !state.configured ? (
        <div className="agnes__notice" role="status">
          <span className="agnes__noticeIcon">
            <IconInfo />
          </span>
          <span className="agnes__noticeText">
            <span className="agnes__noticeTitle">{t('config.title')}</span>
            <span className="agnes__noticeBody">{t('config.body')}</span>
          </span>
        </div>
      ) : null}

      <div className={composerCollapsed ? 'agnes__body agnes__body--collapsed' : 'agnes__body'}>
        {/*
         * Collapsed means GONE, not a 44px rail: a narrow strip with the title
         * turned sideways read as a broken column, and it stole width from the
         * gallery for no control. The one way back is the expand button rendered
         * in the gallery header, which is where the user's attention already is.
         */}
        {composerCollapsed ? null : (
        <section className="agnes__composer" aria-label={tab === 'image' ? t('tab.image') : t('tab.video')}>
          <div className="agnes__composerTop">
          <div className="agnes__tabs" role="tablist" aria-label={t('title')}>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'image'}
              className={tab === 'image' ? 'agnes__tab agnes__tab--on' : 'agnes__tab'}
              onClick={() => setTab('image')}
            >
              <span className="agnes__tabIcon">
                <IconImage />
              </span>
              {t('tab.image')}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'video'}
              className={tab === 'video' ? 'agnes__tab agnes__tab--on' : 'agnes__tab'}
              onClick={() => setTab('video')}
            >
              <span className="agnes__tabIcon">
                <IconVideo />
              </span>
              {t('tab.video')}
            </button>
          </div>
          <button
            type="button"
            className="agnes__iconBtn agnes__composerToggle"
            aria-expanded={true}
            aria-label={t('composer.collapse')}
            title={t('composer.collapse')}
            onClick={toggleComposer}
          >
            <IconArrowLeft />
          </button>
          </div>

          <div className="agnes__composerScroll">

          {error !== null ? (
            <div className="agnes__error" role="alert">
              <span className="agnes__errorIcon">
                <IconAlert />
              </span>
              <span className="agnes__errorText">
                <span className="agnes__errorTitle">{t('status.failed')}</span>
                <span className="agnes__errorBody">{error.message}</span>
                <span className="agnes__actions">
                  {error.retryable ? (
                    <button
                      type="button"
                      className="agnes__button"
                      disabled={disabled}
                      onClick={() => {
                        const request = lastRequest.current
                        if (request !== null) void run(request)
                      }}
                    >
                      <IconReset />
                      {t('gallery.retry')}
                    </button>
                  ) : null}
                  <button type="button" className="agnes__button agnes__button--ghost" onClick={() => setError(null)}>
                    {t('action.dismiss')}
                  </button>
                </span>
              </span>
            </div>
          ) : null}

          {/* One banner per job that has no card of its own. A retry is already
              reported by the record's card, and repeating it here would put two
              progress lines and two cancel buttons for one task on screen. */}
          {pendingJobs.map((job) => (
            <div className="agnes__busy" role="status" aria-live="polite" key={job.id}>
              <span className="agnes__busyRow">
                <span className="agnes__spinner" aria-hidden="true" />
                <span>{job.kind === 'image' ? t('status.generatingImage') : t('status.generatingVideo')}</span>
                <span className="agnes__spacer" />
                {/* Leaving the studio does not stop the job, so the panel must
                    also offer the one action that does. */}
                <button
                  type="button"
                  className="agnes__button agnes__button--ghost agnes__cancelJob"
                  onClick={() => void cancelJob(job.id)}
                >
                  {t('action.cancelJob')}
                </button>
              </span>
              <span className="agnes__busyTrack" aria-hidden="true">
                <span className="agnes__busyBar" />
              </span>
              <span className="agnes__busyHint">{t('hint.background')}</span>
            </div>
          ))}

          {/* The editor's source: shown only for the capability tab it belongs
              to. Switching tabs keeps the edit alive, but the image seed only
              ever applies to an image submit. */}
          {refineSource !== null && refineSource.kind === tab ? (
            <div className="agnes__refine" role="status">
              {refineSeed !== undefined && refineSeed.asset !== undefined ? (
                <img className="agnes__refineThumb" src={refineSeed.asset.src} alt="" />
              ) : (
                <span className="agnes__refineIcon" aria-hidden="true">
                  <IconSpark />
                </span>
              )}
              <span className="agnes__refineText">
                <span className="agnes__refineTitle">
                  {t(refineSource.status === 'failed' ? 'refine.titleFailed' : 'refine.title')}
                </span>
                <span className="agnes__refineBody">
                  {t(refineSource.status === 'failed' ? 'refine.bodyFailed' : 'refine.body')}
                </span>
              </span>
              <span className="agnes__spacer" />
              <button
                type="button"
                className="agnes__button agnes__button--ghost"
                onClick={() => setRefineSource(null)}
              >
                {t('refine.cancel')}
              </button>
            </div>
          ) : null}

          {tab === 'image' ? (
            <div className="agnes__form">
              <PromptBox
                t={t}
                value={imageDraft.prompt}
                disabled={disabled}
                examples={examples}
                configured={state?.configured === true}
                onOptimize={() => api.optimize(imageDraft.prompt, 'image')}
                onChange={(prompt) => setImageDraft({ ...imageDraft, prompt })}
              />

              <SelectField
                label={t('form.model')}
                value={imageDraft.model}
                disabled={disabled}
                options={imageModels.map((model) => ({ value: modelOption(model), label: modelLabel(model) }))}
                onChange={(value) => setImageDraft({ ...imageDraft, model: value })}
              />
              {imageModel === undefined ? <span className="agnes__hint agnes__hint--warn">{t('form.noModel')}</span> : <span className="agnes__hint">{imageModel.note}</span>}

              <Segmented
                t={t}
                label={t('form.size')}
                value={imageDraft.size}
                disabled={disabled}
                options={imageSizeOptions}
                onChange={(value) => setImageDraft({ ...imageDraft, size: value })}
              />

              <Chips
                label={t('form.ratio')}
                value={imageDraft.ratio}
                disabled={disabled}
                showRatio
                options={imageRatioOptions}
                onChange={(value) => setImageDraft({ ...imageDraft, ratio: value })}
              />

              {imageDimension === undefined ? null : (
                <span className="agnes__hintRow">
                  <span className="agnes__hint">
                    {t('hint.dimensions', { width: imageDimension[0], height: imageDimension[1] })}
                  </span>
                </span>
              )}

              <ReferenceList
                t={t}
                urls={imageDraft.references}
                disabled={disabled}
                max={imageModel?.maxImages ?? 8}
                onChange={(references) => setImageDraft({ ...imageDraft, references })}
              />
            </div>
          ) : (
            <div className="agnes__form">
              <PromptBox
                t={t}
                value={videoDraft.prompt}
                disabled={disabled}
                examples={examples}
                configured={state?.configured === true}
                onOptimize={() => api.optimize(videoDraft.prompt, 'video')}
                onChange={(prompt) => setVideoDraft({ ...videoDraft, prompt })}
              />

              <SelectField
                label={t('form.model')}
                value={videoDraft.model}
                disabled={disabled}
                options={videoModels.map((model) => ({ value: modelOption(model), label: modelLabel(model) }))}
                onChange={(value) => setVideoDraft({ ...videoDraft, model: value })}
              />
              {videoModel === undefined ? <span className="agnes__hint agnes__hint--warn">{t('form.noModel')}</span> : <span className="agnes__hint">{videoModel.note}</span>}

              <Segmented
                t={t}
                label={t('form.mode')}
                value={videoDraft.mode}
                disabled={disabled}
                options={videoModeOptions}
                onChange={(value) => setVideoDraft({ ...videoDraft, mode: value })}
              />

              <Chips
                label={t('form.size')}
                value={videoDraft.size}
                disabled={disabled}
                showRatio={false}
                options={videoSizeOptions}
                onChange={(value) => setVideoDraft({ ...videoDraft, size: value })}
              />

              <Chips
                label={t('form.ratio')}
                value={videoDraft.ratio}
                disabled={disabled}
                showRatio
                options={videoRatioOptions}
                onChange={(value) => setVideoDraft({ ...videoDraft, ratio: value })}
              />

              <Chips
                label={t('form.seconds')}
                value={String(videoDraft.seconds)}
                disabled={disabled}
                showRatio={false}
                options={videoSecondsOptions}
                onChange={(value) => setVideoDraft({ ...videoDraft, seconds: Number(value) as VideoSeconds })}
              />

              <label className="agnes__label">
                {t('form.seed')}
                <input
                  className="agnes__field"
                  type="number"
                  min={0}
                  value={videoDraft.seed}
                  disabled={disabled}
                  placeholder={t('form.seedPlaceholder')}
                  onChange={(event) => setVideoDraft({ ...videoDraft, seed: event.target.value })}
                />
              </label>

              {videoDimension === undefined ? null : (
                <span className="agnes__hintRow">
                  <span className="agnes__hint">
                    {t('hint.dimensions', { width: videoDimension[0], height: videoDimension[1] })}
                  </span>
                </span>
              )}

              {videoDraft.mode === 'keyframe' ? (
                <div className="agnes__row">
                  <label className="agnes__label">
                    {t('form.firstFrame')}
                    <input
                      className="agnes__field"
                      type="url"
                      value={videoDraft.firstFrame}
                      disabled={disabled}
                      placeholder={t('form.referencePlaceholder')}
                      onChange={(event) => setVideoDraft({ ...videoDraft, firstFrame: event.target.value })}
                    />
                  </label>
                  <label className="agnes__label">
                    {t('form.lastFrame')}
                    <input
                      className="agnes__field"
                      type="url"
                      value={videoDraft.lastFrame}
                      disabled={disabled}
                      placeholder={t('form.referencePlaceholder')}
                      onChange={(event) => setVideoDraft({ ...videoDraft, lastFrame: event.target.value })}
                    />
                  </label>
                </div>
              ) : null}

              {videoDraft.mode === 'reference' ? (
                <ReferenceList
                  t={t}
                  urls={videoDraft.references}
                  disabled={disabled}
                  max={videoModel?.maxImages ?? 8}
                  onChange={(references) => setVideoDraft({ ...videoDraft, references })}
                />
              ) : null}

              <span className="agnes__hint">{t('hint.videoSlow')}</span>
            </div>
          )}
          </div>

          {/* The action row is pinned, not the last field of a scrolling form:
              on the video tab the submit used to sit below the fold, so the
              panel's primary action needed a page scroll to reach while nothing
              else on screen was moving. */}
          <div className="agnes__composerFoot">
            <button
              type="button"
              className="agnes__button agnes__button--primary"
              disabled={disabled || state?.configured === false || (tab === 'image' ? imageModel === undefined : videoModel === undefined)}
              onClick={tab === 'image' ? submitImage : submitVideo}
            >
              <IconSpark />
              {tab === 'image'
                ? refineSource !== null && refineSource.kind === 'image'
                  ? refineSeed !== undefined
                    ? t('form.submitRefine')
                    : t('form.submitRefineFailed')
                  : t('form.submitImage')
                : refineSource !== null && refineSource.kind === 'video'
                  ? t('form.submitRefineFailed')
                  : t('form.submitVideo')}
            </button>
            <span className="agnes__hint">
              {tab === 'image' ? t('hint.imageFast') : t('hint.videoSlow')}
            </span>
          </div>
        </section>
        )}

        <section className="agnes__gallery" aria-label={t('gallery.title')}>
          <div className="agnes__galleryTop">
          <div className="agnes__galleryHead">
            {composerCollapsed ? (
              <button
                type="button"
                className="agnes__reopen"
                aria-expanded={false}
                aria-label={t('composer.expand')}
                title={t('composer.expand')}
                onClick={toggleComposer}
              >
                <IconArrowRight />
                {t('composer.expand')}
              </button>
            ) : null}
            <h2 className="agnes__galleryTitle">
              <IconFrame />
              {t('gallery.title')}
            </h2>
            <span className="agnes__count">{t('gallery.count', { count: generations.length })}</span>
            <span className="agnes__spacer" />
            <div className="agnes__filters" role="tablist" aria-label={t('gallery.title')}>
              {(['all', 'image', 'video'] as const).map((option) => (
                <button
                  key={option}
                  type="button"
                  role="tab"
                  aria-selected={filter === option}
                  className={filter === option ? 'agnes__filter agnes__filter--on' : 'agnes__filter'}
                  onClick={() => setFilter(option)}
                >
                  {option === 'all'
                    ? t('gallery.all')
                    : option === 'image'
                      ? `${t('gallery.images')} ${String(imageCount)}`
                      : `${t('gallery.videos')} ${String(videoCount)}`}
                </button>
              ))}
            </div>
            {generations.length > 0 ? (
              <button
                type="button"
                className={selecting ? 'agnes__iconBtn agnes__iconBtn--on' : 'agnes__iconBtn'}
                aria-pressed={selecting}
                aria-label={selecting ? t('gallery.selectDone') : t('gallery.select')}
                title={selecting ? t('gallery.selectDone') : t('gallery.select')}
                onClick={selecting ? exitSelection : enterSelection}
              >
                {selecting ? <IconClose /> : <IconTrash />}
              </button>
            ) : null}
          </div>

          {selecting ? (
            <div className="agnes__selectBar" role="toolbar" aria-label={t('gallery.select')}>
              <span className={pickedIds.length === 0 ? 'agnes__selectCount agnes__selectCount--empty' : 'agnes__selectCount'} role="status">
                {pickedIds.length === 0
                  ? t('gallery.selectHint')
                  : t('gallery.selected', { count: pickedIds.length })}
              </span>
              <span className="agnes__spacer" />
              <button type="button" className="agnes__filter" onClick={selectAllVisible} disabled={filtered.length === 0}>
                {t('gallery.selectAll')}
              </button>
              <button
                type="button"
                className="agnes__filter"
                onClick={selectNone}
                disabled={pickedIds.length === 0}
              >
                {t('gallery.selectNone')}
              </button>
              <button
                type="button"
                className="agnes__button agnes__button--danger"
                disabled={disabled || pickedIds.length === 0}
                onClick={() => void removeSelected()}
              >
                <IconTrash />
                {t('gallery.removeSelected')}
              </button>
              <button type="button" className="agnes__filter" onClick={exitSelection}>
                {t('gallery.cancelSelect')}
              </button>
            </div>
          ) : null}
          </div>

          {state === null ? (
            <div className="agnes__empty">
              <span className="agnes__emptyIcon">
                <IconFrame />
              </span>
              <span className="agnes__emptyTitle">{loadError ?? t('gallery.loading')}</span>
              {loadError !== null ? (
                <button type="button" className="agnes__button" onClick={() => { initialLoad() }}>
                  <IconReset />
                  {t('gallery.retry')}
                </button>
              ) : null}
            </div>
          ) : filtered.length === 0 && placeholders.length === 0 ? (
            <div className="agnes__empty">
              <span className="agnes__emptyIcon">
                <IconFrame />
              </span>
              <span className="agnes__emptyTitle">{generations.length === 0 ? t('gallery.empty') : t('gallery.emptyFiltered')}</span>
              <span className="agnes__emptyBody">{generations.length === 0 ? t('gallery.emptyHint') : t('gallery.emptyFilteredHint')}</span>
            </div>
          ) : (
            <div className="agnes__grid">
              {placeholders.map((job) => (
                <PendingCard key={job.id} t={t} kind={job.kind} onCancel={() => void cancelJob(job.id)} />
              ))}
              {chains.map((chain) => (
                <VersionStack
                  key={chain.rootId}
                  t={t}
                  chain={chain}
                  expanded={expandedChains.has(chain.rootId)}
                  retryingIds={retryingRecordIds}
                  retryJobs={retryJobs}
                  refiningId={refineSource?.id}
                  disabled={disabled}
                  selecting={selecting}
                  picked={picked}
                  onTogglePick={togglePicked}
                  onDelete={(id) => void deleteOne(id)}
                  onRetry={(generation) => void retryRecord(generation)}
                  onRetryAll={(generation) => void retryRecordAll(generation)}
                  onEdit={beginRefine}
                  pendingFrom={pendingSources.filter((id) => chain.members.some((member) => member.id === id)).at(0)}
                  onExpand={(rootId, next) => {
                    setExpandedChains((current) => {
                      const updated = new Set(current)
                      if (next) updated.add(rootId)
                      else updated.delete(rootId)
                      return updated
                    })
                  }}
                  onCancelJob={(generation) => {
                    // Cancel the JOB, looked up by the record it replaces: the
                    // panel is not the authority on job ids, `retryOf` is the
                    // link between a record and the attempt running for it.
                    const job = retryJobs.get(generation.id)
                    if (job !== undefined) void cancelJob(job.id)
                  }}
                  onOpen={openViewer}
                  onDetails={openDetails}
                />
              ))}
            </div>
          )}
        </section>
      </div>

      <span className="agnes__hint">{t('hint.key')}</span>

      {details !== null && detailRecord !== undefined ? (
        <CardDetails
          t={t}
          generation={detailRecord}
          version={{ index: details.index, total: details.total }}
          expanded={details.rootId !== undefined && expandedChains.has(details.rootId)}
          retrying={retryingRecordIds.has(detailRecord.id)}
          retryJob={retryJobs.get(detailRecord.id)}
          refining={refineSource?.id === detailRecord.id}
          disabled={disabled}
          opener={details.opener}
          onClose={closeDetails}
          onOpen={openViewer}
          onEdit={(generation) => {
            beginRefine(generation)
            closeDetails()
          }}
          onDelete={(id) => {
            void deleteOne(id)
            closeDetails()
          }}
          onRetry={(generation) => void retryRecord(generation)}
          onRetryAll={(generation) => void retryRecordAll(generation)}
          onCancelJob={(generation) => {
            const job = retryJobs.get(generation.id)
            if (job !== undefined) void cancelJob(job.id)
          }}
          onExpandAll={expandDetailsChain}
        />
      ) : null}

      {viewing !== undefined && viewing.asset !== undefined ? (
        <ImageViewer
          t={t}
          generation={viewing}
          asset={viewing.asset}
          position={{ index: viewingIndex, total: viewable.length }}
          {...(viewable.length > 1 ? { onPrev: () => stepViewer(-1), onNext: () => stepViewer(1) } : {})}
          onClose={closeViewer}
        />
      ) : null}
    </div>
  )
}

/** Re-exported for tests that assert the model table drives the controls. */
export type { ModelSpec }
