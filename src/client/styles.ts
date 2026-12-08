import { createElement, type ReactElement } from 'react'

/**
 * Panel styles for Agnes Studio.
 *
 * One stylesheet string, rendered by the page itself as a `<style>` element, so
 * unmounting the panel removes the rules with no global residue — the Client
 * contract keeps component-local styles inside the component.
 *
 * ## Why host tokens instead of `currentColor` mixes
 *
 * The previous sheet derived every surface from `color-mix(in srgb, currentColor
 * N%, transparent)`. That follows the text colour, but it cannot express a
 * *raised* surface: in light mode every card, input and chip collapsed into the
 * same near-white wash, and in dark mode into the same near-black one. The panel
 * therefore read as one flat grey field with no hierarchy.
 *
 * The host publishes real design tokens (`@deepseek-ai/dsh-client-ui-theme`
 * injects `--dsw-*` custom properties on `body`, and flips them under
 * `body[data-ds-dark-theme]`). Reading them means the panel inherits the exact
 * surfaces, borders, radii and elevations the surrounding app uses, in both
 * themes, without this package shipping a second palette. Every read carries a
 * fallback so an older DSH line that lacks a token still renders.
 *
 * The only fixed colours are the two capability accents. They are artwork, not
 * chrome: the panel is Agnes, and a black-and-white button would lose that.
 */

/** Accent hues for the two capabilities; the rest of the palette is inherited. */
export const ACCENT_IMAGE = '#4f46e5'
export const ACCENT_VIDEO = '#0ea5e9'

export const STUDIO_CSS = `
/* ---------------------------------------------------------------------------
   Tokens
   ---------------------------------------------------------------------------
   Declared on the panel root so every rule below reads one name. "--a-*" values
   are host tokens with a local fallback; the fallbacks are the light-theme
   values the host itself uses, so a DSH line without the token degrades to a
   correct-looking panel rather than to no styling.
   ------------------------------------------------------------------------- */
.agnes,
.agnesSet {
  --a-surface: var(--dsw-alias-bg-layer-1, #fff);
  --a-surface-2: var(--dsw-alias-bg-layer-2, #f9fafb);
  --a-field: var(--dsw-specific-input-major, #fff);
  --a-border: var(--dsw-alias-border-l1, rgba(15, 17, 21, 0.06));
  --a-border-strong: var(--dsw-alias-border-l2, rgba(15, 17, 21, 0.12));
  --a-fg: var(--dsw-alias-label-primary, #0f1115);
  --a-fg-2: var(--dsw-alias-label-secondary, #61666b);
  --a-fg-3: var(--dsw-alias-label-tertiary, #81858c);
  --a-danger: var(--dsw-alias-state-error-primary, #ec1313);
  --a-warn: var(--dsw-alias-state-warn-primary, #f59e0b);
  --a-ok: var(--dsw-alias-state-success-primary, #22c55e);
  --a-radius-sm: var(--dsw-radius-sm, 8px);
  --a-radius: var(--dsw-radius-md, 12px);
  --a-radius-lg: var(--dsw-radius-lg, 16px);
  --a-shadow: var(--dsw-elevation-panel, 0 1px 2px rgba(0, 0, 0, 0.05));
  --a-shadow-lift: var(--dsw-elevation-prominent, 0 2px 6px rgba(0, 0, 0, 0.06), 0 8px 24px rgba(0, 0, 0, 0.06));

  --a-accent: ${ACCENT_IMAGE};
  --a-accent-2: ${ACCENT_VIDEO};
  --a-accent-soft: color-mix(in srgb, var(--a-accent) 12%, transparent);
  --a-accent-line: color-mix(in srgb, var(--a-accent) 42%, transparent);
}

/* The studio page fills the centre column and owns two scrolling panes.
   The SETTINGS page must not do this: DSH's settings shell already provides
   its own scrolling area (the options pane), so a section with height: 100%
   and overflow: hidden clipped every provider below the fold and made the
   whole settings page unscrollable. Content height is therefore the section's
   job; only the studio page claims a fixed height. */
.agnes {
  display: flex;
  flex-direction: column;
  gap: 12px;
  height: 100%;
  min-height: 0;
  box-sizing: border-box;
  /* Fill the centre column instead of shrink-wrapping to its content.
     The parent is a flex row, so without this the page sized itself to the
     composer + gallery minimum (953px inside a 1232px column) and "margin: 0
     auto" then centred that narrower box — leaving a measured 139.5px dead gap
     on the left while the right side had one too. "width: 100%" plus no auto
     margin pins the workspace to the left edge and hands the whole remaining
     width to the gallery. */
  width: 100%;
  max-width: none;
  margin: 0;
  padding: 16px 22px 14px;
  color: var(--a-fg);
  font-size: 13px;
  line-height: 1.55;
  /* The page itself does not scroll: the two panes do, independently. A single
     page scroll made the composer's submit button fall below the fold on the
     video tab, so the primary action of the panel needed a page scroll to
     reach — on a screen where nothing else was moving. */
  overflow: hidden;
}

/* The dark theme lightens the accent: the light-mode indigo is too dark to read
   as a 12px label on a near-black surface, and too dark to show as a 1px border. */
[data-ds-dark-theme] .agnes,
[data-ds-dark-theme] .agnesSet {
  --a-accent: #818cf8;
  --a-accent-2: #38bdf8;
}

/* ---------------------------------------------------------------------------
   Header
   ------------------------------------------------------------------------- */
.agnes__header { display: flex; align-items: flex-start; gap: 11px; flex: none; }

.agnes__brandMark {
  display: grid;
  place-items: center;
  width: 36px;
  height: 36px;
  flex: none;
  border-radius: 11px;
  color: #fff;
  background: linear-gradient(135deg, var(--a-accent), var(--a-accent-2));
  box-shadow: 0 1px 2px rgba(30, 27, 75, 0.2), 0 6px 14px -6px rgba(79, 70, 229, 0.55);
}

.agnes__head { display: flex; flex-direction: column; gap: 1px; min-width: 0; }
.agnes__title {
  margin: 0;
  font-size: 15.5px;
  font-weight: 650;
  line-height: 1.35;
  letter-spacing: -0.01em;
  color: var(--a-fg);
}
.agnes__subtitle {
  margin: 0;
  font-size: 11.5px;
  line-height: 1.45;
  color: var(--a-fg-3);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.agnes__status {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex: none;
  margin-left: auto;
  margin-top: 3px;
  height: 24px;
  padding: 0 10px;
  border: 1px solid var(--a-border);
  border-radius: 999px;
  background: var(--a-surface-2);
  color: var(--a-fg-2);
  font-size: 11px;
  font-weight: 500;
  white-space: nowrap;
}
.agnes__statusDot {
  width: 6px;
  height: 6px;
  flex: none;
  border-radius: 50%;
  background: var(--a-ok);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--a-ok) 16%, transparent);
}
.agnes__status--off { color: var(--a-fg-3); }
.agnes__status--off .agnes__statusDot {
  background: var(--a-warn);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--a-warn) 16%, transparent);
}
.agnes__status--loading .agnes__statusDot {
  background: var(--a-fg-3);
  box-shadow: none;
  animation: agnes-pulse 1.4s ease-in-out infinite;
}
@keyframes agnes-pulse { 0%, 100% { opacity: 0.35; } 50% { opacity: 1; } }

/* ---------------------------------------------------------------------------
   Two-pane body
   ---------------------------------------------------------------------------
   A single 1200px-wide column made every input 1200px wide and pushed the
   gallery below the fold. Composer left, results right: the prompt field gets a
   readable measure, and the gallery gets the space a picture grid needs.
   ------------------------------------------------------------------------- */
.agnes__body {
  display: grid;
  grid-template-columns: minmax(0, 372px) minmax(0, 1fr);
  gap: 16px;
  align-items: stretch;
  flex: 1;
  min-height: 0;
  overflow: hidden;
}
@media (max-width: 940px) {
  /* One column cannot split the remaining height between two scrolling panes
     without each getting half of it, so the page scrolls again and the panes
     stop clipping. */
  .agnes { overflow: auto; }
  .agnes__body { display: flex; flex-direction: column; overflow: visible; }
  .agnes__composer,
  .agnes__gallery { overflow: visible; max-height: none; }
}

/* ---------------------------------------------------------------------------
   Composer
   ------------------------------------------------------------------------- */
.agnes__composer {
  display: flex;
  flex-direction: column;
  min-height: 0;
  padding: 12px;
  overflow: hidden;
  border: 1px solid var(--a-border);
  border-radius: var(--a-radius-lg);
  background: var(--a-surface);
  box-shadow: var(--a-shadow);
}

/* The scrolling half of the composer: tabs, notices and the fields.
   The mask is the scroll affordance: a pane that clips a row of chips mid-height
   with no fade reads as a layout bug, not as "there is more below". */
.agnes__composerScroll {
  display: flex;
  flex-direction: column;
  gap: 12px;
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding-right: 2px;
  padding-bottom: 8px;
  scrollbar-gutter: stable;
  overscroll-behavior: contain;
  -webkit-mask-image: linear-gradient(180deg, #000 0, #000 calc(100% - 22px), transparent 100%);
  mask-image: linear-gradient(180deg, #000 0, #000 calc(100% - 22px), transparent 100%);
}

/* ---------------------------------------------------------------------------
   Collapsible composer
   ---------------------------------------------------------------------------
   Collapsing REMOVES the column; the gallery then owns the full width and the
   one way back is a labelled button in the gallery header. An earlier version
   kept a 44px rail with the title turned sideways: on a wide screen it read as
   a broken column, and on a narrow one it wasted a whole row for one control.
   ------------------------------------------------------------------------- */
.agnes__body--collapsed { grid-template-columns: minmax(0, 1fr); }
.agnes__reopen {
  appearance: none;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex: none;
  height: 24px;
  padding: 0 8px;
  border: 1px solid var(--a-border);
  border-radius: var(--a-radius-sm);
  background: var(--a-surface-2);
  color: var(--a-fg-2);
  font: inherit;
  font-size: 11px;
  font-weight: 550;
  white-space: nowrap;
  cursor: pointer;
  transition: color 120ms ease, background 120ms ease;
}
.agnes__reopen:hover { color: var(--a-fg); background: color-mix(in srgb, var(--a-fg) 6%, transparent); }
.agnes__reopen:focus-visible { outline: 2px solid var(--a-accent); outline-offset: 1px; }
.agnes__composerToggle {
  display: inline-grid;
  place-items: center;
  flex: none;
  width: 26px;
  height: 26px;
  padding: 0;
  border: 1px solid var(--a-border);
  border-radius: var(--a-radius-sm);
  background: var(--a-surface-2);
  color: var(--a-fg-2);
  cursor: pointer;
  transition: color 120ms ease, background 120ms ease;
}
.agnes__composerToggle:hover { color: var(--a-fg); background: color-mix(in srgb, var(--a-fg) 6%, transparent); }
.agnes__composerToggle:focus-visible { outline: 2px solid var(--a-accent); outline-offset: 1px; }
.agnes__composerTop {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: none;
  margin-bottom: 12px;
}
.agnes__composerTop .agnes__tabs { flex: 1; }

/* A hint that names a real configuration gap, not informational copy. */
.agnes__hint--warn { color: var(--a-warn); }

/* The pinned action row. Without it the submit is the last thing in a long form
   and scrolls out of reach on the video tab, which reads as "there is no way to
   submit this". */
.agnes__composerFoot {
  display: flex;
  flex-direction: column;
  gap: 7px;
  flex: none;
  margin-top: 10px;
  padding-top: 10px;
  border-top: 1px solid var(--a-border);
}

.agnes__tabs {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 3px;
  padding: 3px;
  border: 1px solid var(--a-border);
  border-radius: 10px;
  background: var(--a-surface-2);
}
.agnes__tab {
  appearance: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  height: 28px;
  border: 1px solid transparent;
  border-radius: 7px;
  background: transparent;
  color: var(--a-fg-3);
  font: inherit;
  font-size: 12px;
  font-weight: 550;
  cursor: pointer;
  transition: background 120ms ease, color 120ms ease, box-shadow 120ms ease;
}
.agnes__tab:hover { color: var(--a-fg); background: color-mix(in srgb, var(--a-fg) 5%, transparent); }
.agnes__tab--on {
  color: var(--a-fg);
  font-weight: 600;
  background: var(--a-surface);
  border-color: var(--a-border);
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.07);
}
.agnes__tab--on .agnes__tabIcon { color: var(--a-accent); }
.agnes__tab:focus-visible { outline: 2px solid var(--a-accent); outline-offset: 1px; }
.agnes__tabIcon { display: inline-flex; flex: none; color: currentColor; transition: color 120ms ease; }

.agnes__form { display: flex; flex-direction: column; gap: 12px; min-width: 0; }

.agnes__label {
  display: flex;
  flex-direction: column;
  gap: 5px;
  font-size: 11px;
  font-weight: 600;
  color: var(--a-fg-2);
  letter-spacing: 0.01em;
}

/* A prompt field with its own footer: the counter and the example row live
   inside the same border, so the control reads as one box. */
.agnes__promptBox {
  display: flex;
  flex-direction: column;
  border: 1px solid var(--a-border-strong);
  border-radius: var(--a-radius);
  background: var(--a-field);
  transition: border-color 120ms ease, box-shadow 120ms ease;
}
.agnes__promptBox:hover { border-color: color-mix(in srgb, var(--a-fg) 22%, transparent); }
.agnes__promptBox:focus-within {
  border-color: var(--a-accent);
  box-shadow: 0 0 0 3px var(--a-accent-soft);
}
.agnes__prompt {
  display: block;
  width: 100%;
  box-sizing: border-box;
  min-height: 84px;
  padding: 9px 11px 4px;
  border: 0;
  background: transparent;
  color: var(--a-fg);
  font: inherit;
  font-size: 13px;
  line-height: 1.6;
  resize: vertical;
  outline: none;
}
.agnes__prompt::placeholder { color: var(--a-fg-3); }
.agnes__prompt:disabled { cursor: not-allowed; opacity: 0.6; }
.agnes__promptFoot {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 2px 9px 6px;
  min-height: 20px;
}
/* Prompt optimizer: a quiet tertiary action inside the prompt box, so it never
   competes with the primary Generate button below. */
.agnes__optimize {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex: none;
  height: 20px;
  padding: 0 7px;
  border: 1px solid var(--a-border);
  border-radius: var(--a-radius-sm);
  background: var(--a-surface);
  color: var(--a-fg-2);
  font: inherit;
  font-size: 10.5px;
  font-weight: 600;
  white-space: nowrap;
  cursor: pointer;
  transition: border-color 120ms ease, color 120ms ease, background 120ms ease;
}
.agnes__optimize:hover:not(:disabled) {
  border-color: var(--a-accent-line);
  color: var(--a-accent);
  background: var(--a-accent-soft);
}
.agnes__optimize:disabled { opacity: 0.5; cursor: default; }
.agnes__optimize:focus-visible { outline: 2px solid var(--a-accent); outline-offset: 1px; }

.agnes__optimizedTag {
  flex: none;
  max-width: 15ch;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 10.5px;
  color: var(--a-accent);
}
.agnes__undo {
  appearance: none;
  flex: none;
  padding: 0;
  border: 0;
  background: none;
  color: var(--a-fg-3);
  font: inherit;
  font-size: 10.5px;
  text-decoration: underline;
  text-underline-offset: 2px;
  cursor: pointer;
}
.agnes__undo:hover { color: var(--a-fg); }

.agnes__counter {
  margin-left: auto;
  flex: none;
  font-size: 10.5px;
  color: var(--a-fg-3);
  font-variant-numeric: tabular-nums;
}
.agnes__counter--near { color: var(--a-warn); }

/* Example prompts: three chips that fill the empty composer. Without them the
   first run is a blank textarea and a disabled-looking button. */
.agnes__examples { display: flex; flex-wrap: wrap; gap: 4px; }
.agnes__example {
  appearance: none;
  max-width: 100%;
  padding: 3px 8px;
  border: 1px dashed var(--a-border-strong);
  border-radius: 999px;
  background: transparent;
  color: var(--a-fg-3);
  font: inherit;
  font-size: 10.5px;
  cursor: pointer;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  transition: color 120ms ease, border-color 120ms ease, background 120ms ease;
}
.agnes__example:hover:not(:disabled) {
  color: var(--a-accent);
  border-color: var(--a-accent-line);
  background: var(--a-accent-soft);
}
.agnes__example:disabled { opacity: 0.5; cursor: not-allowed; }

/* Select with a positioned chevron; "appearance: none" alone leaves no affordance. */
.agnes__selectWrap { position: relative; display: block; }
.agnes__selectWrap .agnes__chevron {
  position: absolute;
  top: 50%;
  right: 9px;
  transform: translateY(-50%);
  pointer-events: none;
  color: var(--a-fg-3);
}
.agnes__field {
  appearance: none;
  width: 100%;
  box-sizing: border-box;
  height: 32px;
  padding: 0 10px;
  border: 1px solid var(--a-border-strong);
  border-radius: var(--a-radius-sm);
  background: var(--a-field);
  color: var(--a-fg);
  font: inherit;
  font-size: 12.5px;
  font-weight: 500;
  transition: border-color 120ms ease, box-shadow 120ms ease;
}
.agnes__field:hover:not(:disabled) { border-color: color-mix(in srgb, var(--a-fg) 22%, transparent); }
.agnes__field:focus-visible {
  outline: none;
  border-color: var(--a-accent);
  box-shadow: 0 0 0 3px var(--a-accent-soft);
}
.agnes__field:disabled { opacity: 0.55; cursor: not-allowed; }
select.agnes__field { padding-right: 28px; cursor: pointer; }
textarea.agnes__field { height: auto; min-height: 72px; padding: 8px 10px; resize: vertical; line-height: 1.55; }

.agnes__row { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }

/* Segmented single-choice control: 2–4 options, every option visible, one press
   to change. A <select> hides the alternatives behind a popup and, at four
   options, costs a click more for no benefit. */
.agnes__seg {
  display: grid;
  grid-auto-flow: column;
  grid-auto-columns: minmax(0, 1fr);
  gap: 3px;
  padding: 3px;
  border: 1px solid var(--a-border);
  border-radius: 9px;
  background: var(--a-surface-2);
}
.agnes__segBtn {
  appearance: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  height: 25px;
  padding: 0 6px;
  border: 1px solid transparent;
  border-radius: 6px;
  background: transparent;
  color: var(--a-fg-3);
  font: inherit;
  font-size: 11.5px;
  font-weight: 550;
  white-space: nowrap;
  cursor: pointer;
  transition: background 120ms ease, color 120ms ease, box-shadow 120ms ease;
}
.agnes__segBtn:hover:not(:disabled) { color: var(--a-fg); background: color-mix(in srgb, var(--a-fg) 6%, transparent); }
.agnes__segBtn--on {
  color: var(--a-fg);
  font-weight: 600;
  background: var(--a-surface);
  border-color: var(--a-border);
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.08);
}
.agnes__segBtn:focus-visible { outline: 2px solid var(--a-accent); outline-offset: 1px; }
.agnes__segBtn:disabled { opacity: 0.5; cursor: not-allowed; }

/* Option chips: larger sets (8 ratios, 9 durations) that would not fit a
   segmented control without shrinking the labels to illegibility. */
.agnes__chips { display: flex; flex-wrap: wrap; gap: 5px; }
.agnes__chip {
  appearance: none;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 25px;
  padding: 0 9px;
  border: 1px solid var(--a-border);
  border-radius: 999px;
  background: var(--a-surface-2);
  color: var(--a-fg-2);
  font: inherit;
  font-size: 11px;
  font-weight: 550;
  cursor: pointer;
  transition: color 120ms ease, border-color 120ms ease, background 120ms ease;
}
.agnes__chip:hover:not(:disabled) { color: var(--a-fg); border-color: var(--a-border-strong); }
.agnes__chip--on {
  color: var(--a-accent);
  border-color: var(--a-accent-line);
  background: var(--a-accent-soft);
  font-weight: 600;
}
.agnes__chip:focus-visible { outline: 2px solid var(--a-accent); outline-offset: 1px; }
.agnes__chip:disabled { opacity: 0.5; cursor: not-allowed; }

/* A tiny proportional box, so "16:9" is recognisable before it is read. */
.agnes__ratioGlyph {
  display: block;
  flex: none;
  box-sizing: border-box;
  border: 1.5px solid currentColor;
  border-radius: 2px;
  opacity: 0.75;
}

.agnes__hint {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 10.5px;
  font-weight: 400;
  color: var(--a-fg-3);
}
.agnes__hintRow { display: flex; align-items: center; gap: 6px; margin-top: -4px; }

/* References */
.agnes__refs { display: flex; flex-direction: column; gap: 6px; }
.agnes__refRow { display: flex; gap: 6px; align-items: center; }
.agnes__refRow .agnes__field { flex: 1; min-width: 0; }
.agnes__refAdd {
  appearance: none;
  align-self: flex-start;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 27px;
  padding: 0 10px;
  border: 1px dashed var(--a-border-strong);
  border-radius: 999px;
  background: transparent;
  color: var(--a-fg-2);
  font: inherit;
  font-size: 11px;
  font-weight: 550;
  cursor: pointer;
  transition: color 120ms ease, border-color 120ms ease, background 120ms ease;
}
.agnes__refAdd:hover:not(:disabled) {
  color: var(--a-accent);
  border-color: var(--a-accent-line);
  background: var(--a-accent-soft);
}
.agnes__refAdd:disabled { opacity: 0.5; cursor: not-allowed; }
.agnes__refAdd:focus-visible { outline: 2px solid var(--a-accent); outline-offset: 2px; }

/* ---------------------------------------------------------------------------
   Buttons
   ------------------------------------------------------------------------- */
.agnes__button {
  appearance: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  height: 30px;
  padding: 0 12px;
  border: 1px solid var(--a-border-strong);
  border-radius: var(--a-radius-sm);
  background: var(--a-surface);
  color: var(--a-fg);
  font: inherit;
  font-size: 12px;
  font-weight: 550;
  white-space: nowrap;
  cursor: pointer;
  transition: background 120ms ease, border-color 120ms ease, box-shadow 120ms ease, transform 80ms ease;
}
.agnes__button:hover:not(:disabled) { background: color-mix(in srgb, var(--a-fg) 5%, var(--a-surface)); }
.agnes__button:active:not(:disabled) { transform: translateY(1px); }
.agnes__button:disabled { opacity: 0.5; cursor: not-allowed; }
.agnes__button:focus-visible { outline: 2px solid var(--a-accent); outline-offset: 2px; }

/* The one accent-filled control in the panel.
   The previous version kept the gradient and dropped it to "opacity: .45" when
   disabled, which over a white page is a pale lilac slab with white text on it —
   unreadable, and it made the panel's primary action look broken rather than
   unavailable. A disabled primary is now a flat muted surface, and the gradient
   only ever appears at full strength. */
.agnes__button--primary {
  width: 100%;
  height: 36px;
  border-color: transparent;
  color: #fff;
  font-size: 12.5px;
  font-weight: 650;
  letter-spacing: 0.01em;
  background: linear-gradient(135deg, ${ACCENT_IMAGE} 0%, ${ACCENT_IMAGE} 42%, ${ACCENT_VIDEO} 100%);
  box-shadow: 0 1px 2px rgba(30, 27, 75, 0.22), 0 6px 16px -7px rgba(79, 70, 229, 0.6);
}
.agnes__button--primary:hover:not(:disabled) {
  background: linear-gradient(135deg, ${ACCENT_IMAGE} 0%, ${ACCENT_IMAGE} 42%, ${ACCENT_VIDEO} 100%);
  filter: brightness(1.07) saturate(1.04);
  box-shadow: 0 2px 4px rgba(30, 27, 75, 0.24), 0 10px 22px -8px rgba(79, 70, 229, 0.7);
}
.agnes__button--primary:disabled {
  background: var(--a-surface-2);
  border-color: var(--a-border);
  color: var(--a-fg-3);
  box-shadow: none;
  filter: none;
  opacity: 1;
}
.agnes__button--danger { color: var(--a-danger); border-color: color-mix(in srgb, var(--a-danger) 40%, transparent); }
.agnes__button--danger:hover:not(:disabled) { background: color-mix(in srgb, var(--a-danger) 9%, var(--a-surface)); }
.agnes__button--ghost { border-color: transparent; background: transparent; color: var(--a-fg-2); font-weight: 500; }
.agnes__button--ghost:hover:not(:disabled) { background: color-mix(in srgb, var(--a-fg) 7%, transparent); color: var(--a-fg); }

.agnes__iconBtn {
  appearance: none;
  display: inline-grid;
  place-items: center;
  width: 27px;
  height: 27px;
  flex: none;
  border: 1px solid transparent;
  border-radius: 7px;
  background: transparent;
  color: var(--a-fg-3);
  cursor: pointer;
  transition: background 120ms ease, color 120ms ease;
}
.agnes__iconBtn:hover:not(:disabled) { background: color-mix(in srgb, var(--a-fg) 8%, transparent); color: var(--a-fg); }
.agnes__iconBtn:disabled { opacity: 0.4; cursor: not-allowed; }
.agnes__iconBtn:focus-visible { outline: 2px solid var(--a-accent); outline-offset: 1px; }
.agnes__iconBtn--danger:hover:not(:disabled) {
  background: color-mix(in srgb, var(--a-danger) 12%, transparent);
  color: var(--a-danger);
}
/* A toggle that is currently ON (the gallery's multi-select entry point). */
.agnes__iconBtn--on,
.agnes__iconBtn--on:hover:not(:disabled) {
  border-color: var(--a-accent-line);
  background: var(--a-accent-soft);
  color: var(--a-accent);
}

.agnes__actions { display: flex; flex-wrap: wrap; align-items: center; gap: 7px; }

/* ---------------------------------------------------------------------------
   Notices, errors, progress
   ------------------------------------------------------------------------- */
.agnes__notice {
  display: flex;
  gap: 9px;
  padding: 10px 11px;
  border: 1px solid color-mix(in srgb, var(--a-warn) 38%, transparent);
  border-radius: var(--a-radius);
  background: color-mix(in srgb, var(--a-warn) 9%, transparent);
}
.agnes__noticeIcon { flex: none; margin-top: 1px; color: var(--a-warn); }
.agnes__noticeText { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.agnes__noticeTitle { font-size: 12px; font-weight: 600; color: var(--a-fg); }
.agnes__noticeBody { font-size: 11.5px; line-height: 1.5; color: var(--a-fg-2); }

.agnes__error {
  display: flex;
  gap: 9px;
  padding: 10px 11px;
  border: 1px solid color-mix(in srgb, var(--a-danger) 36%, transparent);
  border-radius: var(--a-radius);
  background: color-mix(in srgb, var(--a-danger) 7%, transparent);
}
.agnes__errorIcon { flex: none; margin-top: 1px; color: var(--a-danger); }
.agnes__errorText { display: flex; flex-direction: column; gap: 3px; min-width: 0; flex: 1; }
.agnes__errorTitle { font-size: 12px; font-weight: 600; color: var(--a-fg); }
.agnes__errorBody { font-size: 11.5px; line-height: 1.5; color: var(--a-fg-2); white-space: pre-wrap; word-break: break-word; }
.agnes__error .agnes__actions { gap: 5px; margin-top: 2px; }
.agnes__error .agnes__button { height: 26px; font-size: 11.5px; padding: 0 10px; }

.agnes__busy {
  display: flex;
  flex-direction: column;
  gap: 7px;
  padding: 9px 11px;
  border: 1px solid var(--a-accent-line);
  border-radius: var(--a-radius);
  background: var(--a-accent-soft);
}
.agnes__busyRow { display: flex; align-items: center; gap: 8px; font-size: 11.5px; color: var(--a-fg); }
.agnes__cancelJob { height: 20px; padding: 0 8px; font-size: 10.5px; }
.agnes__busyHint { font-size: 10.5px; color: var(--a-fg-3); }
.agnes__busyTrack {
  position: relative;
  height: 2px;
  border-radius: 2px;
  overflow: hidden;
  background: color-mix(in srgb, var(--a-accent) 20%, transparent);
}
.agnes__busyBar {
  position: absolute;
  inset: 0 auto 0 0;
  width: 38%;
  border-radius: 2px;
  background: linear-gradient(90deg, transparent, var(--a-accent), transparent);
  animation: agnes-indeterminate 1.5s ease-in-out infinite;
}
@keyframes agnes-indeterminate {
  0% { transform: translateX(-105%); }
  100% { transform: translateX(370%); }
}

.agnes__refine {
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 9px 11px;
  border: 1px solid var(--a-accent-line);
  border-radius: var(--a-radius);
  background: var(--a-accent-soft);
}
.agnes__refineThumb {
  width: 38px;
  height: 38px;
  flex: none;
  border-radius: var(--a-radius-sm);
  border: 1px solid var(--a-border);
  background: var(--a-surface-2);
  object-fit: cover;
}
.agnes__refineIcon {
  width: 30px;
  height: 30px;
  flex: none;
  display: grid;
  place-items: center;
  color: var(--a-accent);
}
.agnes__refineText { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.agnes__refineTitle { font-size: 12px; font-weight: 600; color: var(--a-fg); }
.agnes__refineBody { font-size: 10.5px; line-height: 1.45; color: var(--a-fg-2); }
.agnes__refine .agnes__button { height: 24px; padding: 0 9px; font-size: 11px; }

.agnes__spinner {
  width: 12px;
  height: 12px;
  flex: none;
  border-radius: 50%;
  border: 2px solid color-mix(in srgb, var(--a-accent) 25%, transparent);
  border-top-color: var(--a-accent);
  animation: agnes-spin 700ms linear infinite;
}
@keyframes agnes-spin { to { transform: rotate(360deg); } }

/* ---------------------------------------------------------------------------
   Gallery
   ------------------------------------------------------------------------- */
.agnes__gallery {
  display: flex;
  flex-direction: column;
  gap: 11px;
  min-width: 0;
  min-height: 0;
  overflow-y: auto;
  padding-right: 2px;
  scrollbar-gutter: stable;
  overscroll-behavior: contain;
}

/* The header and the pick bar stick together: a selection toolbar that scrolls
   away above the cards it acts on would strand the user mid-selection. */
.agnes__galleryTop {
  position: sticky;
  top: 0;
  z-index: 1;
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding-bottom: 2px;
  background: var(--dsw-alias-bg-base, Canvas);
}
.agnes__galleryHead {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.agnes__galleryTitle {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  margin: 0;
  font-size: 13px;
  font-weight: 650;
  color: var(--a-fg);
}
.agnes__count {
  padding: 1px 7px;
  border: 1px solid var(--a-border);
  border-radius: 999px;
  background: var(--a-surface-2);
  color: var(--a-fg-3);
  font-size: 10.5px;
  font-weight: 500;
  font-variant-numeric: tabular-nums;
}
.agnes__spacer { flex: 1; }

.agnes__filters {
  display: inline-flex;
  gap: 2px;
  padding: 3px;
  border: 1px solid var(--a-border);
  border-radius: 999px;
  background: var(--a-surface-2);
}
.agnes__filter {
  appearance: none;
  height: 21px;
  padding: 0 9px;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: var(--a-fg-3);
  font: inherit;
  font-size: 10.5px;
  font-weight: 600;
  white-space: nowrap;
  cursor: pointer;
  transition: background 120ms ease, color 120ms ease;
}
.agnes__filter:hover { color: var(--a-fg); }
.agnes__filter--on {
  color: var(--a-fg);
  background: var(--a-surface);
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.09);
}
.agnes__filter:focus-visible { outline: 2px solid var(--a-accent); outline-offset: 1px; }

/* ---------------------------------------------------------------------------
   Multi-select deletion
   ---------------------------------------------------------------------------
   The old global delete was all-or-nothing. The trash button now opens a pick
   surface instead: this bar explains the mode and is the only place the delete
   commit lives, so a stray click on a card can select but never destroy.
   ------------------------------------------------------------------------- */
.agnes__selectBar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  padding: 7px 9px;
  border: 1px solid var(--a-accent-line);
  border-radius: var(--a-radius);
  background: var(--a-accent-soft);
}
.agnes__selectCount {
  font-size: 11.5px;
  font-weight: 600;
  color: var(--a-fg);
  font-variant-numeric: tabular-nums;
}
.agnes__selectCount--empty { font-weight: 500; color: var(--a-fg-3); }
.agnes__selectBar .agnes__filter { height: 24px; }
.agnes__selectBar .agnes__button { height: 26px; padding: 0 10px; font-size: 11.5px; }

.agnes__empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 7px;
  padding: 46px 22px;
  border: 1px dashed var(--a-border-strong);
  border-radius: var(--a-radius-lg);
  background: color-mix(in srgb, var(--a-fg) 1.5%, transparent);
  text-align: center;
}
.agnes__emptyIcon {
  display: grid;
  place-items: center;
  width: 42px;
  height: 42px;
  margin-bottom: 2px;
  border: 1px solid var(--a-border);
  border-radius: 13px;
  background: var(--a-surface);
  color: var(--a-fg-3);
  box-shadow: var(--a-shadow);
}
.agnes__emptyTitle { font-size: 12.5px; font-weight: 600; color: var(--a-fg-2); }
.agnes__emptyBody { max-width: 36ch; font-size: 11.5px; line-height: 1.55; color: var(--a-fg-3); }

.agnes__grid {
  display: grid;
  /* The 18px gap is the card-back budget: three backs step 4px each and stay in
     the gutter instead of touching the next card. The right/bottom padding
     keeps the last column/row's backs from widening the scroll area. */
  gap: 18px;
  grid-template-columns: repeat(auto-fill, minmax(196px, 1fr));
  align-items: start;
  padding-right: 20px;
  padding-bottom: 18px;
}

.agnes__card {
  display: flex;
  flex-direction: column;
  min-width: 0;
  overflow: hidden;
  border: 1px solid var(--a-border);
  border-radius: var(--a-radius);
  background: var(--a-surface);
  transition: border-color 140ms ease, box-shadow 140ms ease, transform 140ms ease;
}
.agnes__card:hover {
  border-color: var(--a-border-strong);
  box-shadow: var(--a-shadow-lift);
  transform: translateY(-1px);
}
.agnes__card--failed { border-color: color-mix(in srgb, var(--a-danger) 38%, transparent); }
/* A record retried from its own card: the accent border marks the row the user
   restarted, so the card reads as "working" rather than "failed". */
.agnes__card--retrying { border-color: color-mix(in srgb, var(--a-accent) 45%, transparent); }
.agnes__card--refining {
  border-color: color-mix(in srgb, var(--a-accent) 48%, transparent);
  box-shadow: 0 0 0 2px var(--a-accent-soft);
}

/* One card in pick mode IS the checkbox. Resetting the button chrome is what
   lets it keep the ordinary card's look while staying one accessible control. */
.agnes__card--select {
  appearance: none;
  position: relative;
  width: 100%;
  padding: 0;
  align-items: stretch;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
}
.agnes__card--select:hover { transform: none; }
.agnes__card--picked,
.agnes__card--picked:hover {
  border-color: var(--a-accent);
  box-shadow: 0 0 0 2px var(--a-accent-soft);
}
.agnes__pickMark {
  position: absolute;
  top: 8px;
  left: 8px;
  z-index: 2;
  display: grid;
  place-items: center;
  width: 21px;
  height: 21px;
  border: 1.5px solid rgba(255, 255, 255, 0.92);
  border-radius: 7px;
  background: rgba(0, 0, 0, 0.34);
  color: #fff;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.3);
}
.agnes__card--picked .agnes__pickMark {
  border-color: var(--a-accent);
  background: var(--a-accent);
}
.agnes__pickDash { width: 9px; height: 2px; border-radius: 2px; background: currentColor; }
.agnes__pickCount {
  position: absolute;
  right: 7px;
  bottom: 7px;
  display: inline-flex;
  align-items: center;
  gap: 3px;
  height: 19px;
  padding: 0 6px;
  border-radius: 999px;
  background: rgba(0, 0, 0, 0.56);
  color: #fff;
  font-size: 10px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}
.agnes__card--select:focus-visible { outline: 2px solid var(--a-accent); outline-offset: 2px; }

/* A uniform 4:3 frame with "cover": a ragged grid of natural aspect ratios
   leaves holes under every short card and reads as a layout bug. The crop is a
   preview only — the viewer shows the whole picture. */
.agnes__thumbFrame,
.agnes__thumbButton {
  position: relative;
  display: block;
  width: 100%;
  aspect-ratio: 4 / 3;
  margin: 0;
  padding: 0;
  border: 0;
  overflow: hidden;
  background: var(--a-surface-2);
}
.agnes__thumbButton { appearance: none; color: inherit; font: inherit; cursor: zoom-in; }
.agnes__thumbButton:disabled { cursor: default; }
/* A positioning context for the corner chrome (the expanded card's 收起 pill)
   that must not be nested inside the picture button. */
.agnes__thumbWrap { position: relative; display: block; min-width: 0; }
.agnes__thumbWrap > .agnes__thumbButton,
.agnes__thumbWrap > .agnes__thumbFrame { width: 100%; }
.agnes__thumb {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
  transition: transform 240ms ease;
}
.agnes__thumbButton:hover .agnes__thumb { transform: scale(1.025); }

/* Hover affordance on the thumbnail: without it nothing signals that the
   picture is clickable, and the 打开原图 button below the fold was the only hint. */
.agnes__thumbVeil {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  gap: 4px;
  color: #fff;
  background: linear-gradient(180deg, rgba(0, 0, 0, 0) 35%, rgba(0, 0, 0, 0.42) 100%);
  opacity: 0;
  transition: opacity 150ms ease;
}
.agnes__thumbVeilInner {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 4px 10px;
  border: 1px solid rgba(255, 255, 255, 0.28);
  border-radius: 999px;
  background: rgba(12, 14, 20, 0.42);
  backdrop-filter: blur(6px);
  font-size: 10.5px;
  font-weight: 600;
}
.agnes__thumbButton:hover .agnes__thumbVeil,
.agnes__thumbButton:focus-visible .agnes__thumbVeil { opacity: 1; }
.agnes__thumbButton:focus-visible { outline: 2px solid var(--a-accent); outline-offset: -2px; }

/* A failed record has no picture: show the error glyph on the empty frame so the
   card is not a blank grey rectangle with a caption. */
.agnes__thumbEmpty {
  display: grid;
  place-items: center;
  width: 100%;
  height: 100%;
  color: color-mix(in srgb, var(--a-danger) 60%, transparent);
  background: color-mix(in srgb, var(--a-danger) 5%, transparent);
}

/* A video keeps its own aspect: letterboxing a 16:9 clip inside a 4:3 frame with
   "cover" would crop the picture the user is trying to watch. */
.agnes__thumb--contain { object-fit: contain; background: #0b0d12; }

/* The in-flight card.
   The previous panel showed a single line of text above the gallery while a
   request ran, so a slow video looked like nothing was happening. A skeleton
   card in the grid occupies the slot the result will fill. */
.agnes__card--pending { pointer-events: none; }
.agnes__pendingShine {
  position: absolute;
  inset: 0;
  background: linear-gradient(100deg, transparent 20%, color-mix(in srgb, var(--a-fg) 6%, transparent) 50%, transparent 80%);
  background-size: 220% 100%;
  animation: agnes-shimmer 1.6s ease-in-out infinite;
}
@keyframes agnes-shimmer {
  0% { background-position: 130% 0; }
  100% { background-position: -30% 0; }
}
.agnes__pendingBadge {
  position: absolute;
  inset: auto 0 0 0;
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 8px 10px;
  font-size: 10.5px;
  font-weight: 550;
  color: var(--a-fg-2);
  background: linear-gradient(180deg, transparent, color-mix(in srgb, var(--a-surface) 88%, transparent));
}
.agnes__pendingLine {
  display: block;
  height: 7px;
  border-radius: 4px;
  background: color-mix(in srgb, var(--a-fg) 8%, transparent);
}

.agnes__cardBody { display: flex; flex-direction: column; gap: 6px; padding: 9px 10px 10px; }
/* The prompt + summary is the details trigger. It is a full-bleed button (the
   negative margin cancels the card body's padding) so the whole text block is
   one target, while the action row below stays outside it. */
.agnes__cardBodyBtn {
  position: relative;
  display: block;
  width: calc(100% + 20px);
  margin: -9px -10px 0;
  padding: 9px 10px 4px;
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
  box-sizing: border-box;
}
.agnes__cardBodyBtn:hover { background: color-mix(in srgb, var(--a-accent) 4%, transparent); }
.agnes__cardBodyBtn:focus-visible { outline: 2px solid var(--a-accent); outline-offset: -2px; }
.agnes__meta {
  display: flex;
  align-items: center;
  gap: 5px;
  margin-top: 3px;
  min-width: 0;
  font-size: 10px;
  color: var(--a-fg-3);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  overflow: hidden;
}
.agnes__metaEntry { display: inline-flex; align-items: center; gap: 5px; min-width: 0; }
.agnes__metaModel { font-weight: 600; color: var(--a-fg-2); overflow: hidden; text-overflow: ellipsis; }
.agnes__metaDot { width: 2px; height: 2px; border-radius: 50%; background: currentColor; opacity: 0.65; flex: none; }
.agnes__more {
  position: absolute;
  right: 10px;
  bottom: 5px;
  font-size: 10px;
  font-weight: 600;
  color: var(--a-accent);
  opacity: 0;
  transform: translateX(-2px);
  transition: opacity 120ms ease, transform 120ms ease;
}
.agnes__cardBodyBtn:hover .agnes__more,
.agnes__cardBodyBtn:focus-visible .agnes__more { opacity: 1; transform: none; }
.agnes__promptText {
  margin: 0;
  font-size: 11.5px;
  line-height: 1.5;
  color: var(--a-fg);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  word-break: break-word;
}
.agnes__facts { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 8px; }
.agnes__fact {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 10px;
  color: var(--a-fg-3);
  font-variant-numeric: tabular-nums;
}
.agnes__factDot { width: 2px; height: 2px; border-radius: 50%; background: currentColor; opacity: 0.6; }
.agnes__failText { margin: 0; font-size: 11px; line-height: 1.45; color: var(--a-danger); word-break: break-word; }
.agnes__retryHint { font-size: 10px; color: var(--a-fg-3); }

.agnes__cardActions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 1px;
  margin-top: 1px;
  padding-top: 6px;
  border-top: 1px solid var(--a-border);
}
/* Four actions share a narrow card: let each label stay on one line and let the
   row wrap as a whole rather than squeezing a label into two characters per row. */
.agnes__cardActions .agnes__open {
  flex: none;
  padding: 0 6px;
  gap: 4px;
  font-size: 10.5px;
  white-space: nowrap;
}
.agnes__open {
  appearance: none;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 26px;
  padding: 0 8px;
  border: 1px solid transparent;
  border-radius: 7px;
  background: transparent;
  color: var(--a-fg-2);
  font: inherit;
  font-size: 11px;
  font-weight: 550;
  cursor: pointer;
  transition: background 120ms ease, color 120ms ease;
}
.agnes__open:hover:not(:disabled) { background: color-mix(in srgb, var(--a-fg) 7%, transparent); color: var(--a-fg); }
.agnes__open:disabled { opacity: 0.45; cursor: not-allowed; }
.agnes__open:focus-visible { outline: 2px solid var(--a-accent); outline-offset: 1px; }

.agnes__srOnly {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
  border: 0;
}

/* ---------------------------------------------------------------------------
   Lightbox
   ---------------------------------------------------------------------------
   Rendered in the component tree with "position: fixed" rather than through a
   portal: the browser bundle's envelope can only resolve "react", so importing
   react-dom would break module loading. A fixed overlay is enough because the
   panel's own scroll container establishes no containing block for it.
   Colours here are literal black/white on purpose: the sheet sits above the whole
   app in both themes, and a theme token would make the backdrop follow the page
   instead of dimming it.
   ------------------------------------------------------------------------- */
.agnes__lightbox {
  position: fixed;
  inset: 0;
  z-index: 2147483000;
  display: flex;
  flex-direction: column;
  background: rgba(7, 9, 13, 0.9);
  color: #fff;
  animation: agnes-lightbox-in 130ms ease-out both;
}
@keyframes agnes-lightbox-in { from { opacity: 0; } to { opacity: 1; } }

.agnes__lightboxBar {
  display: flex;
  align-items: center;
  gap: 10px;
  flex: none;
  padding: 9px 12px;
  background: linear-gradient(180deg, rgba(0, 0, 0, 0.35), rgba(0, 0, 0, 0));
}
.agnes__lightboxMeta { display: flex; flex-direction: column; gap: 0; min-width: 0; margin-right: auto; }
.agnes__lightboxTitle {
  font-size: 12px;
  font-weight: 600;
  line-height: 1.45;
  color: #fff;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 52ch;
}
.agnes__lightboxSub {
  font-size: 10.5px;
  line-height: 1.45;
  color: rgba(255, 255, 255, 0.55);
  font-variant-numeric: tabular-nums;
}

/* Grouped controls read as one instrument cluster instead of five loose
   buttons floating in the corner. */
.agnes__lightboxGroup {
  display: inline-flex;
  align-items: center;
  gap: 1px;
  flex: none;
  padding: 2px;
  border: 1px solid rgba(255, 255, 255, 0.16);
  border-radius: 9px;
  background: rgba(255, 255, 255, 0.08);
  backdrop-filter: blur(10px);
}
.agnes__lightboxBtn {
  appearance: none;
  display: inline-grid;
  place-items: center;
  width: 28px;
  height: 26px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: rgba(255, 255, 255, 0.86);
  cursor: pointer;
  transition: background 120ms ease, color 120ms ease;
}
.agnes__lightboxBtn:hover:not(:disabled) { background: rgba(255, 255, 255, 0.16); color: #fff; }
.agnes__lightboxBtn:disabled { opacity: 0.35; cursor: not-allowed; }
.agnes__lightboxBtn:focus-visible { outline: 2px solid #fff; outline-offset: -2px; }

.agnes__lightboxZoom {
  min-width: 40px;
  padding: 0 5px;
  text-align: center;
  font-size: 10.5px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  color: rgba(255, 255, 255, 0.82);
}

.agnes__lightboxSave {
  appearance: none;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 30px;
  padding: 0 11px;
  flex: none;
  border: 1px solid rgba(255, 255, 255, 0.2);
  border-radius: 8px;
  background: rgba(255, 255, 255, 0.1);
  color: #fff;
  font: inherit;
  font-size: 11.5px;
  font-weight: 600;
  text-decoration: none;
  cursor: pointer;
  backdrop-filter: blur(10px);
  transition: background 120ms ease, border-color 120ms ease;
}
.agnes__lightboxSave:hover { background: rgba(255, 255, 255, 0.18); border-color: rgba(255, 255, 255, 0.3); }
.agnes__lightboxSave:focus-visible { outline: 2px solid #fff; outline-offset: 2px; }

.agnes__lightboxStage {
  position: relative;
  flex: 1;
  min-height: 0;
  display: grid;
  place-items: center;
  overflow: hidden;
  cursor: zoom-in;
  touch-action: none;
}
.agnes__lightboxStage--pannable { cursor: grab; }
.agnes__lightboxStage--pannable[data-panning="true"] { cursor: grabbing; }

.agnes__lightboxImage {
  display: block;
  max-width: calc(100vw - 128px);
  max-height: calc(100vh - 128px);
  object-fit: contain;
  user-select: none;
  -webkit-user-select: none;
  -webkit-user-drag: none;
  touch-action: none;
  transform-origin: center center;
  will-change: transform;
  transition: transform 150ms ease-out;
  border-radius: 2px;
  box-shadow: 0 24px 70px -20px rgba(0, 0, 0, 0.8);
  cursor: inherit;
}
/* While a pointer drag is live the transform is written every frame, so a
   transition would make the picture lag the cursor. */
.agnes__lightboxImage[data-dragging="true"] { transition: none; }

/* Previous/next float over the stage edges: they are navigation between
   records, not part of the picture, so they must not shift its centring. */
.agnes__lightboxNav {
  position: absolute;
  top: 50%;
  transform: translateY(-50%);
  display: grid;
  place-items: center;
  width: 40px;
  height: 56px;
  border: 1px solid rgba(255, 255, 255, 0.16);
  border-radius: 12px;
  background: rgba(14, 17, 24, 0.5);
  color: #fff;
  cursor: pointer;
  backdrop-filter: blur(10px);
  opacity: 0.75;
  transition: opacity 120ms ease, background 120ms ease;
}
.agnes__lightboxNav:hover { opacity: 1; background: rgba(14, 17, 24, 0.72); }
.agnes__lightboxNav:focus-visible { outline: 2px solid #fff; outline-offset: 2px; }
.agnes__lightboxNav--prev { left: 14px; }
.agnes__lightboxNav--next { right: 14px; }

.agnes__lightboxFoot {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 12px;
  flex: none;
  padding: 6px 14px 11px;
  font-size: 10.5px;
  color: rgba(255, 255, 255, 0.55);
}
.agnes__lightboxHint { display: inline-flex; align-items: center; gap: 5px; }
.agnes__lightboxKbd {
  display: inline-block;
  min-width: 16px;
  padding: 0 4px;
  border: 1px solid rgba(255, 255, 255, 0.22);
  border-radius: 4px;
  background: rgba(255, 255, 255, 0.08);
  font-family: var(--dsw-font-markdown-code-font-family, ui-monospace, SFMono-Regular, Menlo, monospace);
  font-size: 9.5px;
  line-height: 15px;
  text-align: center;
  color: rgba(255, 255, 255, 0.72);
}

/* ---------------------------------------------------------------------------
   Version stack (the "pile")
   ---------------------------------------------------------------------------
   One lineage ("继续编辑" runs) is ONE gallery cell, drawn the way WeChat draws
   several photos sent together: the newest card on the face, the older ones as
   blank card backs peeking out to the right and down, and a horizontal draw
   through them.

   Three things have to be true at once:

   1. The face is exactly the size of a single card. The card backs are siblings
      of the card, painted behind it, offset into the grid gap. They never take
      layout space, never cover the picture, and cannot be clicked.
   2. The card does not move while the pointer is on it. Every version's shot
      and body stay mounted, ALL bodies share one grid cell, and a draw is an
      opacity/transform animation — never a reflow, a resize or a remount.
   3. It must say "there are more of these" BEFORE the gesture is used. The
      card backs and the pager do that without a numbered rail taking a row.
   ------------------------------------------------------------------------- */
.agnes__stackWrap {
  position: relative;
  isolation: isolate;
  min-width: 0;
  /* Three card backs step this far right/down; the grid gap is 18px. */
  --agnes-deck-step: 4px;
  --agnes-deck-tilt: 0.5deg;
}

/* The blank backs of the cards below the face: a paint-only layer behind the
   card. Absolute positioning is what keeps them out of the grid's sizing and
   out of its scrollable width (the grid reserves room with its padding). */
.agnes__stackDeck {
  position: absolute;
  inset: 0;
  z-index: 0;
  pointer-events: none;
}

.agnes__stackEdge {
  --d: 1;
  position: absolute;
  inset: 0;
  border: 1px solid var(--a-border-strong);
  border-radius: var(--a-radius);
  background: color-mix(in srgb, var(--a-fg) 8%, var(--a-surface));
  box-shadow: 0 2px 6px rgba(15, 17, 21, 0.08);
  transform:
    translate(calc(var(--d) * var(--agnes-deck-step)), calc(var(--d) * var(--agnes-deck-step)))
    rotate(calc(var(--d) * var(--agnes-deck-tilt)));
  transform-origin: 50% 50%;
  transition:
    transform 260ms cubic-bezier(0.22, 1, 0.36, 1),
    opacity 200ms ease-out;
}
.agnes__stackEdge[data-depth='2'] { --d: 2; }
.agnes__stackEdge[data-depth='3'] { --d: 3; }

/* The card sits above its own backs. */
.agnes__stackWrap > .agnes__card {
  position: relative;
  z-index: 1;
}
/* While a card is being drawn the whole face lifts a hair and throws a deeper
   shadow: the motion says "this card is being handled", not just "its picture
   changed". Transform only, so the grid does not reflow. */
.agnes__stackWrap[data-switching='true'] > .agnes__card--stack {
  transform: translateY(-2px);
  box-shadow: 0 10px 26px -12px rgba(15, 17, 21, 0.28), var(--a-shadow-lift);
}

/* The face's picture area: exactly a single card's 4:3 frame. */
.agnes__stackMedia {
  position: relative;
  aspect-ratio: 4 / 3;
  overflow: hidden;
  background: var(--a-surface-2);
  touch-action: pan-y;
  cursor: grab;
  isolation: isolate;
}
.agnes__stackMedia:active { cursor: grabbing; }
.agnes__stackMedia:focus-visible { outline: 2px solid var(--a-accent); outline-offset: -2px; }

.agnes__stackShots {
  position: absolute;
  inset: 0;
}

/* One picture in the stack. Only the face is visible at rest; during a draw the
   leaving and arriving shots are visible and animated. */
.agnes__stackShot {
  position: absolute;
  inset: 0;
  opacity: 0;
  visibility: hidden;
  will-change: transform, opacity;
  transition:
    opacity 180ms ease-out,
    visibility 0s linear 180ms;
}
.agnes__stackShot.is-on {
  opacity: 1;
  visibility: visible;
  transition:
    opacity 180ms ease-out,
    visibility 0s;
  z-index: 2;
}
.agnes__stackShot.is-out-left,
.agnes__stackShot.is-out-right,
.agnes__stackShot.is-in-deck,
.agnes__stackShot.is-in-left {
  visibility: visible;
  pointer-events: none;
}
.agnes__stackShot.is-out-left {
  z-index: 3;
  animation: agnes-draw-out-left 220ms cubic-bezier(0.42, 0, 0.58, 1) forwards;
}
.agnes__stackShot.is-out-right {
  z-index: 3;
  animation: agnes-draw-out-right 220ms cubic-bezier(0.42, 0, 0.58, 1) forwards;
}
.agnes__stackShot.is-in-deck {
  z-index: 4;
  animation: agnes-draw-in-deck 330ms cubic-bezier(0.16, 1, 0.3, 1) forwards;
}
.agnes__stackShot.is-in-left {
  z-index: 4;
  animation: agnes-draw-in-left 330ms cubic-bezier(0.16, 1, 0.3, 1) forwards;
}

/* The draw. The old picture leaves toward the upper left; the new one rises
   from the first card-back position (4px right/down, half a degree tilted) and
   squares itself up. Only transform/opacity, so the frame never reflows. */
@keyframes agnes-draw-out-left {
  from { transform: translate3d(0, 0, 0) rotate(0deg) scale(1); opacity: 1; }
  to { transform: translate3d(-12%, -9%, 0) rotate(-3.4deg) scale(0.955); opacity: 0; }
}
@keyframes agnes-draw-in-deck {
  from { transform: translate3d(4px, 4px, 0) rotate(0.5deg); opacity: 0.35; }
  55% { opacity: 1; }
  to { transform: translate3d(0, 0, 0) rotate(0deg) scale(1); opacity: 1; }
}
@keyframes agnes-draw-out-right {
  from { transform: translate3d(0, 0, 0) rotate(0deg) scale(1); opacity: 1; }
  to { transform: translate3d(12%, -9%, 0) rotate(3.4deg) scale(0.955); opacity: 0; }
}
@keyframes agnes-draw-in-left {
  from { transform: translate3d(-12%, -9%, 0) rotate(-3.4deg) scale(0.955); opacity: 0.35; }
  55% { opacity: 1; }
  to { transform: translate3d(0, 0, 0) rotate(0deg) scale(1); opacity: 1; }
}

/* While the pointer drags, the whole hand follows it. One inherited custom
   property, so following the pointer costs a paint and never a React render. */
.agnes__stackMedia[style*='--agnes-drag'] .agnes__stackShots {
  transform: translate3d(var(--agnes-drag), 0, 0);
}

/* Chrome: the expand/collapse pill, the pager and the pending status. The layer
   ignores the pointer; its children take it back, so a click on the picture
   still opens the viewer while the controls stay reachable. */
.agnes__stackChrome {
  position: absolute;
  inset: 0;
  z-index: 6;
  pointer-events: none;
}
.agnes__stackChrome > * { pointer-events: auto; }

.agnes__stackExpand {
  position: absolute;
  top: 8px;
  right: 8px;
  appearance: none;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 24px;
  padding: 0 8px 0 7px;
  border: 1px solid rgba(255, 255, 255, 0.16);
  border-radius: 999px;
  background: rgba(10, 12, 18, 0.5);
  color: #fff;
  font: inherit;
  font-size: 10.5px;
  font-weight: 650;
  letter-spacing: 0.01em;
  white-space: nowrap;
  cursor: pointer;
  backdrop-filter: blur(10px);
  opacity: 0.86;
  transition: opacity 120ms ease, background 120ms ease;
}
.agnes__stackExpand:hover { opacity: 1; background: rgba(10, 12, 18, 0.7); }
.agnes__stackExpand:focus-visible { outline: 2px solid #fff; outline-offset: 1px; }
.agnes__stackExpand svg { width: 12px; height: 12px; }

.agnes__stackPager {
  position: absolute;
  left: 50%;
  bottom: 8px;
  transform: translateX(-50%);
  display: inline-flex;
  align-items: center;
  gap: 1px;
  height: 24px;
  padding: 0 2px;
  border-radius: 999px;
  background: rgba(10, 12, 18, 0.56);
  box-shadow: 0 1px 6px rgba(0, 0, 0, 0.28), inset 0 0 0 1px rgba(255, 255, 255, 0.13);
  backdrop-filter: blur(10px);
  color: #fff;
  font-size: 10.5px;
  font-weight: 650;
  font-variant-numeric: tabular-nums;
}
.agnes__stackArrow {
  appearance: none;
  display: grid;
  place-items: center;
  width: 22px;
  height: 22px;
  padding: 0;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: rgba(255, 255, 255, 0.82);
  cursor: pointer;
  transition: background 110ms ease, color 110ms ease;
}
.agnes__stackArrow svg { width: 13px; height: 13px; }
.agnes__stackArrow:hover:not(:disabled) { background: rgba(255, 255, 255, 0.16); color: #fff; }
.agnes__stackArrow:disabled { opacity: 0.28; cursor: default; }
.agnes__stackArrow:focus-visible { outline: 2px solid #fff; outline-offset: -2px; }
.agnes__stackCounter { min-width: 36px; text-align: center; letter-spacing: 0.01em; }

.agnes__stackPending {
  position: absolute;
  top: 8px;
  left: 8px;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 24px;
  padding: 0 8px;
  border-radius: 999px;
  background: rgba(10, 12, 18, 0.56);
  color: #fff;
  font-size: 10.5px;
  font-weight: 600;
  white-space: nowrap;
  backdrop-filter: blur(10px);
}
.agnes__stackPending .agnes__spinner { width: 11px; height: 11px; border-width: 1.5px; }

/* Inside a stack the picture is a draw surface first and a button second. The
   generic card's thumbnail affordances fight both: the 2.5% zoom is a transform
   under a pointer that is trying to drag, and the "查看大图" veil covers the
   corner the pager occupies. The action row still offers 查看大图. */
.agnes__stackMedia .agnes__thumbButton:hover .agnes__thumb { transform: none; }
.agnes__stackMedia .agnes__thumbVeil { display: none; }
.agnes__stackMedia .agnes__thumb { -webkit-user-drag: none; user-select: none; }
.agnes__stackMedia .agnes__thumbWrap,
.agnes__stackMedia .agnes__thumbButton,
.agnes__stackMedia .agnes__thumbFrame { height: 100%; }

/* Every body shares ONE grid cell. The tallest version therefore sets the card's
   height, and drawing a card shifts nothing. */
.agnes__stackBodies {
  position: relative;
  display: grid;
  grid-template-areas: 'body';
}
.agnes__stackBody {
  grid-area: body;
  min-width: 0;
}
.agnes__stackBody--off {
  /* visibility rather than display:none or content-visibility:hidden on
     purpose: those two remove the box, which would collapse the shared grid
     cell and make the card shrink and grow as the version changes. */
  visibility: hidden;
  pointer-events: none;
}

/* The expanded group's header spans the whole grid row. The collapse pill is
   NOT here: it lives in the first card's top-right corner, exactly where the
   pile's expand pill was, so the control never moves. */
.agnes__stackExpandedBar {
  grid-column: 1 / -1;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 0 2px 6px;
  border-bottom: 1px solid var(--a-border);
}
.agnes__stackExpandedLabel {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 11px;
  font-weight: 600;
  color: var(--a-fg-2);
}

.agnes__attempts {
  display: inline-flex;
  align-items: center;
  font-size: 10px;
  font-weight: 600;
  color: var(--a-accent);
  font-variant-numeric: tabular-nums;
}

/* ---------------------------------------------------------------------------
   Details dialog
   ---------------------------------------------------------------------------
   The card stays scannable; everything that was printed on it lives here. The
   picture keeps its own viewer: the thumbnail opens the lightbox above this
   dialog rather than replacing it.
   ------------------------------------------------------------------------- */
.agnes__detailsBackdrop {
  position: fixed;
  inset: 0;
  z-index: 2147482000;
  display: grid;
  place-items: center;
  background: rgba(12, 14, 20, 0.34);
  backdrop-filter: blur(2px);
  animation: agnes-details-fade 130ms ease-out both;
}
@keyframes agnes-details-fade {
  from { opacity: 0; }
  to { opacity: 1; }
}
.agnes__detailsDialog {
  width: 560px;
  max-width: calc(100vw - 40px);
  max-height: min(720px, calc(100vh - 48px));
  display: flex;
  flex-direction: column;
  overflow: hidden;
  border: 1px solid var(--a-border);
  border-radius: 16px;
  background: var(--a-surface);
  box-shadow: 0 18px 50px -12px rgba(15, 17, 21, 0.35), 0 2px 8px rgba(15, 17, 21, 0.08);
  animation: agnes-details-rise 180ms cubic-bezier(0.16, 1, 0.3, 1) both;
}
@keyframes agnes-details-rise {
  from { transform: translateY(8px) scale(0.985); opacity: 0; }
  to { transform: none; opacity: 1; }
}
.agnes__detailsHead {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: none;
  padding: 12px 14px;
  border-bottom: 1px solid var(--a-border);
}
.agnes__detailsTitle { font-size: 12.5px; font-weight: 650; color: var(--a-fg); }
.agnes__detailsClose {
  margin-left: auto;
  appearance: none;
  display: grid;
  place-items: center;
  width: 26px;
  height: 26px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--a-fg-3);
  cursor: pointer;
}
.agnes__detailsClose:hover { background: var(--a-surface-2); color: var(--a-fg); }
.agnes__detailsClose:focus-visible { outline: 2px solid var(--a-accent); outline-offset: -2px; }
.agnes__detailsBody {
  padding: 14px;
  overflow: auto;
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.agnes__detailsPreviewRow { display: flex; gap: 12px; min-width: 0; }
.agnes__detailsThumbBtn {
  appearance: none;
  flex: none;
  width: 118px;
  height: 88px;
  padding: 0;
  border: 1px solid var(--a-border);
  border-radius: 10px;
  overflow: hidden;
  background: var(--a-surface-2);
  cursor: zoom-in;
}
.agnes__detailsThumbBtn:focus-visible { outline: 2px solid var(--a-accent); outline-offset: 2px; }
.agnes__detailsThumb { display: block; width: 118px; height: 88px; object-fit: cover; }
.agnes__detailsThumb--empty {
  display: grid;
  place-items: center;
  width: 118px;
  height: 88px;
  border: 1px solid var(--a-border);
  border-radius: 10px;
  background: var(--a-surface-2);
  color: color-mix(in srgb, var(--a-danger) 60%, transparent);
}
.agnes__detailsPromptWrap { display: flex; flex-direction: column; gap: 5px; min-width: 0; }
.agnes__detailsPrompt {
  margin: 0;
  font-size: 12px;
  line-height: 1.55;
  color: var(--a-fg);
  word-break: break-word;
}
.agnes__detailsSub { font-size: 10.5px; color: var(--a-fg-3); font-variant-numeric: tabular-nums; }
.agnes__detailsCopy {
  appearance: none;
  align-self: flex-start;
  margin-top: 2px;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--a-accent);
  font: inherit;
  font-size: 10.5px;
  font-weight: 600;
  cursor: pointer;
}
.agnes__detailsCopy:hover { text-decoration: underline; }
.agnes__detailsSection {
  font-size: 10.5px;
  font-weight: 600;
  color: var(--a-fg-3);
  letter-spacing: 0.02em;
  margin: 2px 0 -4px;
}
.agnes__detailsGrid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 0 18px;
  margin: 0;
}
.agnes__detailRow {
  display: flex;
  align-items: baseline;
  gap: 8px;
  padding: 5px 0;
  border-bottom: 1px dashed var(--a-border);
  min-width: 0;
}
.agnes__detailRow dt { flex: none; width: 58px; margin: 0; font-size: 10.5px; color: var(--a-fg-3); }
.agnes__detailRow dd {
  margin: 0;
  min-width: 0;
  font-size: 11px;
  color: var(--a-fg);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}
.agnes__detailsError {
  margin: 0;
  font-size: 11px;
  line-height: 1.5;
  color: var(--a-danger);
  word-break: break-word;
}
.agnes__detailsExpand {
  appearance: none;
  align-self: flex-start;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 26px;
  padding: 0 10px;
  border: 1px solid var(--a-border-strong);
  border-radius: 8px;
  background: var(--a-surface);
  color: var(--a-fg-2);
  font: inherit;
  font-size: 10.5px;
  font-weight: 600;
  cursor: pointer;
}
.agnes__detailsExpand:hover { color: var(--a-fg); background: var(--a-surface-2); }
.agnes__detailsFoot {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 3px;
  flex: none;
  padding: 9px 12px;
  border-top: 1px solid var(--a-border);
  background: var(--a-surface-2);
}
.agnes__detailsFoot .agnes__open { height: 27px; padding: 0 8px; font-size: 10.5px; white-space: nowrap; }
.agnes__detailsDone {
  appearance: none;
  height: 27px;
  padding: 0 10px;
  border: 1px solid var(--a-border-strong);
  border-radius: 7px;
  background: var(--a-surface);
  color: var(--a-fg-2);
  font: inherit;
  font-size: 10.5px;
  font-weight: 600;
  cursor: pointer;
}
.agnes__detailsDone:hover { color: var(--a-fg); background: var(--a-surface-2); }
.agnes__detailsDone:focus-visible,
.agnes__detailsExpand:focus-visible { outline: 2px solid var(--a-accent); outline-offset: 1px; }

/* Between attempts of a continuous retry nothing is being generated: the
   shimmer is dimmed to a static tint so the card does not look busy while it
   waits out a full queue. */
.agnes__pendingShine--waiting { animation: none; opacity: 0.5; }



/* ---------------------------------------------------------------------------
   Settings page
   ---------------------------------------------------------------------------
   One settings section inside DSH's own settings shell. It inherits the same
   tokens as the studio panel, so switching DSH theme or locale keeps it looking
   like part of the app rather than a second design system.
   ------------------------------------------------------------------------- */
.agnesSet {
  display: flex;
  flex-direction: column;
  gap: 14px;
  width: 100%;
  min-width: 0;
  box-sizing: border-box;
  color: var(--a-fg);
  font-size: 13px;
  line-height: 1.55;
}
.agnesSet__head { display: flex; flex-direction: column; gap: 5px; }
.agnesSet__titleRow { display: flex; align-items: center; gap: 9px; flex-wrap: wrap; }
.agnesSet__title { margin: 0; font-size: 15px; font-weight: 650; letter-spacing: -0.01em; }
.agnesSet__intro { margin: 0; font-size: 12px; line-height: 1.55; color: var(--a-fg-2); }
.agnesSet__hint { font-size: 11px; line-height: 1.5; color: var(--a-fg-3); }
.agnesSet__warn { margin: 2px 0 0; font-size: 12px; line-height: 1.5; color: var(--a-warn); }

.agnesSet__badge {
  display: inline-flex;
  align-items: center;
  height: 21px;
  padding: 0 9px;
  border: 1px solid var(--a-border);
  border-radius: 999px;
  background: var(--a-surface-2);
  color: var(--a-fg-2);
  font-size: 11px;
  font-weight: 550;
  white-space: nowrap;
}
.agnesSet__badge--custom { border-color: var(--a-accent-line); background: var(--a-accent-soft); color: var(--a-accent); }

.agnesSet__error,
.agnesSet__notice,
.agnesSet__loading {
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding: 9px 11px;
  border: 1px solid var(--a-border);
  border-radius: var(--a-radius);
  background: var(--a-surface-2);
  font-size: 12px;
  line-height: 1.5;
}
.agnesSet__error { border-color: color-mix(in srgb, var(--a-danger) 38%, var(--a-border)); color: var(--a-fg); }
.agnesSet__error strong { color: var(--a-danger); font-size: 12px; }
.agnesSet__notice { border-color: color-mix(in srgb, var(--a-ok) 38%, var(--a-border)); color: var(--a-fg-2); }

.agnesSet__group { display: flex; flex-direction: column; gap: 9px; }
.agnesSet__groupHead { display: flex; align-items: center; gap: 8px; }
.agnesSet__groupTitle { margin: 0; font-size: 12.5px; font-weight: 650; }
.agnesSet__count { font-size: 11px; color: var(--a-fg-3); font-variant-numeric: tabular-nums; }
.agnesSet__spacer { flex: 1; }
.agnesSet__empty {
  margin: 0;
  padding: 12px;
  border: 1px dashed var(--a-border-strong);
  border-radius: var(--a-radius);
  color: var(--a-fg-3);
  font-size: 12px;
  text-align: center;
}

.agnesSet__add {
  appearance: none;
  height: 26px;
  padding: 0 10px;
  border: 1px solid var(--a-border-strong);
  border-radius: 999px;
  background: var(--a-surface);
  color: var(--a-fg-2);
  font: inherit;
  font-size: 11.5px;
  font-weight: 600;
  cursor: pointer;
  white-space: nowrap;
}
.agnesSet__add:hover:not(:disabled) { color: var(--a-accent); border-color: var(--a-accent-line); background: var(--a-accent-soft); }
.agnesSet__add:disabled { opacity: 0.5; cursor: default; }

.agnesSet__card {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px;
  border: 1px solid var(--a-border);
  border-radius: var(--a-radius-lg);
  background: var(--a-surface);
  box-shadow: var(--a-shadow);
}
.agnesSet__cardHead { display: flex; align-items: flex-end; gap: 9px; }
.agnesSet__kind {
  display: inline-flex;
  align-items: center;
  flex: none;
  height: 24px;
  padding: 0 9px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
  color: #fff;
  background: var(--a-accent);
}
.agnesSet__kind--video { background: var(--a-accent-2); }
.agnesSet__field { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
.agnesSet__field--grow { flex: 1; }
.agnesSet__label { font-size: 10.5px; font-weight: 600; color: var(--a-fg-2); letter-spacing: 0.01em; }
.agnesSet__input {
  width: 100%;
  box-sizing: border-box;
  height: 30px;
  padding: 0 9px;
  border: 1px solid var(--a-border-strong);
  border-radius: var(--a-radius-sm);
  background: var(--a-field);
  color: var(--a-fg);
  font: inherit;
  font-size: 12px;
}
.agnesSet__input:focus { outline: 2px solid var(--a-accent); outline-offset: 0; border-color: transparent; }
.agnesSet__input:disabled { opacity: 0.6; }
.agnesSet__grid { display: grid; grid-template-columns: 1fr 1fr; gap: 9px; }
.agnesSet__toggles { display: flex; align-items: center; gap: 16px; flex-wrap: wrap; }
.agnesSet__check { display: inline-flex; align-items: center; gap: 6px; font-size: 11.5px; color: var(--a-fg-2); cursor: pointer; }
.agnesSet__check input { accent-color: var(--a-accent); }
.agnesSet__remove {
  flex: none;
  width: 27px;
  height: 27px;
  margin-bottom: 1px;
  border: 1px solid var(--a-border);
  border-radius: var(--a-radius-sm);
  background: var(--a-surface-2);
  color: var(--a-fg-3);
  font-size: 17px;
  line-height: 1;
  cursor: pointer;
}
.agnesSet__remove:hover:not(:disabled) { color: var(--a-danger); border-color: color-mix(in srgb, var(--a-danger) 38%, var(--a-border)); }
.agnesSet__remove:disabled { opacity: 0.45; cursor: default; }

.agnesSet__foot {
  display: flex;
  align-items: center;
  gap: 9px;
  flex-wrap: wrap;
  padding-top: 12px;
  border-top: 1px solid var(--a-border);
}
.agnesSet__save,
.agnesSet__reset {
  appearance: none;
  height: 32px;
  padding: 0 16px;
  border-radius: 9px;
  font: inherit;
  font-size: 12.5px;
  font-weight: 600;
  cursor: pointer;
}
.agnesSet__save {
  border: 1px solid transparent;
  color: #fff;
  background: linear-gradient(135deg, var(--a-accent), var(--a-accent-2));
  box-shadow: 0 1px 2px rgba(30, 27, 75, 0.18);
}
.agnesSet__save:disabled { opacity: 0.55; cursor: default; }
.agnesSet__reset {
  border: 1px solid var(--a-border-strong);
  background: var(--a-surface);
  color: var(--a-fg-2);
}
.agnesSet__reset:hover:not(:disabled) { color: var(--a-fg); }
.agnesSet__reset:disabled { opacity: 0.55; cursor: default; }

.agnesSet__defaults {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px;
  border: 1px solid var(--a-border);
  border-radius: var(--a-radius-lg);
  background: var(--a-surface);
}
.agnesSet__badge--key {
  border-color: color-mix(in srgb, var(--a-ok) 36%, var(--a-border));
  background: color-mix(in srgb, var(--a-ok) 12%, transparent);
  color: var(--a-ok);
}
.agnesSet__badge--warn {
  border-color: color-mix(in srgb, var(--a-warn) 36%, var(--a-border));
  background: color-mix(in srgb, var(--a-warn) 12%, transparent);
  color: var(--a-warn);
}
.agnesSet__provider {
  border: 1px solid var(--a-border);
  border-radius: var(--a-radius-lg);
  background: var(--a-surface);
  box-shadow: var(--a-shadow);
}
.agnesSet__providerHead {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  padding: 10px 12px;
  cursor: pointer;
  list-style: none;
}
.agnesSet__providerHead::-webkit-details-marker { display: none; }
.agnesSet__providerName { font-size: 12.5px; font-weight: 650; }
.agnesSet__providerDriver { font-size: 10.5px; color: var(--a-fg-3); }
.agnesSet__providerBody {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 10px 12px 12px;
  border-top: 1px solid var(--a-border);
}
.agnesSet__keyRow { display: flex; align-items: flex-end; gap: 8px; flex-wrap: wrap; }
.agnesSet__mini {
  flex: none;
  padding: 5px 9px;
  border: 1px solid var(--a-border);
  border-radius: var(--a-radius-sm);
  background: var(--a-surface);
  color: var(--a-fg-2);
  font: inherit;
  font-size: 11px;
  cursor: pointer;
}
.agnesSet__mini:hover:not(:disabled) { color: var(--a-fg); border-color: var(--a-border-strong); }
.agnesSet__mini:disabled { opacity: 0.5; cursor: default; }
.agnesSet__advanced {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 8px 10px;
  border: 1px dashed var(--a-border);
  border-radius: var(--a-radius-sm);
}
.agnesSet__advanced summary { cursor: pointer; font-size: 11.5px; color: var(--a-fg-2); }
.agnesSet__model {
  display: flex;
  flex-direction: column;
  gap: 7px;
  padding: 9px 10px;
  border: 1px solid var(--a-border);
  border-radius: var(--a-radius-sm);
  background: var(--a-surface-2);
}
.agnesSet__modelHead { display: flex; align-items: center; gap: 8px; }
.agnesSet__input--id { flex: 1.4; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
.agnesSet__grid--three { grid-template-columns: repeat(3, 1fr); }
.agnesSet__checks { margin: 5px 0 0; padding-left: 18px; font-size: 11.5px; line-height: 1.6; }
.agnesSet__checkOk { color: var(--a-ok); }
.agnesSet__checkFail { color: var(--a-danger); }
.agnesSet__addProvider {
  display: flex;
  flex-direction: column;
  gap: 9px;
  padding: 12px;
  border: 1px dashed var(--a-border);
  border-radius: var(--a-radius-lg);
}

@media (max-width: 560px) {
  .agnesSet__grid,
  .agnesSet__grid--three { grid-template-columns: 1fr; }
  .agnesSet__cardHead { flex-wrap: wrap; }
}

@media (prefers-reduced-motion: reduce) {
  .agnes__lightbox { animation: none; }
  .agnes__lightboxImage { transition: none; }
  .agnes__thumb { transition: none; }
  .agnes__card { transition: none; }
  .agnes__card:hover { transform: none; }
  .agnes__busyBar { animation-duration: 3.2s; }
  .agnes__spinner { animation-duration: 2.4s; }
  .agnes__status--loading .agnes__statusDot { animation: none; opacity: 0.6; }
  /* A draw becomes an instant swap: the card backs still update, but no
     transform runs between the two faces. */
  .agnes__stackShot,
  .agnes__stackShot.is-on,
  .agnes__stackEdge { transition: none; }
  .agnes__stackShot.is-out-left,
  .agnes__stackShot.is-out-right,
  .agnes__stackShot.is-in-deck,
  .agnes__stackShot.is-in-left { animation: none; }
  .agnes__detailsBackdrop,
  .agnes__detailsDialog { animation: none; }
}

@media (max-width: 620px) {
  .agnes { padding: 14px 13px 18px; }
  .agnes__row { grid-template-columns: 1fr; }
  .agnes__grid {
    grid-template-columns: repeat(auto-fill, minmax(148px, 1fr));
    gap: 12px;
    padding-right: 14px;
    padding-bottom: 14px;
  }
  /* At 12px the three backs need a shorter step and tilt to stay in the gutter. */
  .agnes__stackWrap { --agnes-deck-step: 2.5px; --agnes-deck-tilt: 0.4deg; }
  .agnes__lightboxTitle { max-width: 24ch; }
  .agnes__lightboxNav { width: 34px; height: 46px; }
  /* The details dialog becomes a bottom sheet: a 560px card would not fit, and
     a centred modal on a phone hides the gallery it belongs to. */
  .agnes__detailsBackdrop { align-items: end; }
  .agnes__detailsDialog {
    width: 100%;
    max-width: 100%;
    max-height: 82vh;
    border-radius: 16px 16px 0 0;
  }
  .agnes__detailsGrid { grid-template-columns: 1fr; }
}
`

/** Render the panel stylesheet as a React element. */
export function StudioStyles(): ReactElement {
  // `createElement` rather than JSX so this module stays a plain `.ts` file: the
  // stylesheet is one static string, never user data, so React can own the text
  // child directly with no escaping concern.
  return createElement('style', null, STUDIO_CSS)
}
