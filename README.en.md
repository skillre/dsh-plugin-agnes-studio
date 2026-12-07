# @skillre/dsh-plugin-agnes-studio

> Status: 0.9.0 · verified on DSH `0.2.2-rc.2` and `0.2.2-rc.5` (2026-12)

A general **media studio**: image/video providers, models, keys and parameters are configured in DSH
Settings, or by an agent through conversation. Five built-in drivers (Agnes, Volcengine Ark,
DashScope, OpenAI, Kling) plus legacy tool-name aliases. Two entry points:

- **Sidebar panel**: click "Media Studio" in the DSH left sidebar. The composer sits on the left
  (prompt, model, resolution, aspect ratio) and the result gallery on the right; each pane scrolls on
  its own, and the generate button is pinned to the foot of the composer so it is always one click
  away. The composer can be collapsed: the whole column disappears and the gallery header keeps a
  single "Expand settings" button — no leftover strip with a sideways title. Small
  mutually-exclusive sets (resolution, video mode) render as a segmented control; larger sets (aspect
  ratios, durations) as chips that draw their own proportions. "View full size" on a result — or a
  click on the thumbnail — opens an in-panel viewer: scroll to zoom, drag to pan, double-click to
  zoom, Escape or a backdrop click to close, and arrow keys to step through the gallery. The panel
  never opens a popup or leaves the app.
- **Session tools**: say "draw a …" or "generate a … video". The model calls `media_image` /
  `media_video`, and an image arrives in the conversation as a real DSH image block. The old
  `media_image` / `media_video` names stay registered as deprecated aliases.
- **Agent-configured providers**: `media_provider_list` / `media_provider_save` /
  `media_provider_remove` / `media_provider_test`, plus the runtime skill `media-provider-setup`,
  teach an agent what to ask, what to write and how to verify it.

[中文](README.md)

## What it does

| Capability | Providers / models | Parameters |
|---|---|---|
| Text-to-image, image-to-image, multi-image composition | built-in `agnes` (3 image models), `ark` (Seedream 4.0), `dashscope` (Wan), `openai` (gpt-image), `kling` | Declared per model: sizes, ratios, max reference images; each driver maps them to its vendor's fields |
| Text-to-video, image-to-video, keyframes, references | `agnes` (2 video models), `ark` (Seedance), `dashscope` (Wan video), `openai` (Sora), `kling` | Declared per model: modes, sizes, ratios, durations, seed, first/last frame and references |
| Agent-configured providers | every driver | id, baseUrl, models, credential references, default models; an API key can be stored write-only |

Parameters are not free-form: the panel's options come from the model capability table, and the Host
validates against the same table before sending. Pick `agnes-video-2.5-flash` and the resolution list
collapses to 720P, because that model accepts nothing else upstream — so the UI can never offer a
value the API would reject with HTTP 400.

**A result can be continued, and the versions stack in one card.** A finished image card offers
"Continue editing": its prompt, model, resolution, aspect ratio and reference images come back into the
composer, and the picture itself is submitted as the next request's **reference image**
(image-to-image) — say what should change and what must stay in the prompt. A failed card offers
"Edit & retry": no retyping, the parameters return to the form for adjustment.

A new version does **not** open another card: it joins the original as a pile, the way a chat app shows
several photos sent together. The badge reads "Version 2 of 3", the newest version is the print on the
face of the pile, and the other versions fan out to the **left and right** as narrow strips showing
**their own picture** rather than a grey decorative bar — so "there are other shots underneath" is
visible before anything is touched. Four gestures, none of which fights the others:

- **Swipe** — a two-finger horizontal trackpad swipe, or a horizontal drag on the picture, flips one
  version at a time like leafing through a stack of prints; the arrow keys do the same. Swiping past
  either end stops there instead of jumping back to the other end.
- **The switch deals like a card** — the incoming version slides in from the side with a slight tilt
  and scale and squares up on the face, while the version it replaces shrinks back the other way and
  fades; it reads as a print being dealt off a deck rather than as the picture blinking.
- **Browsing never moves the card** — every version is already loaded and the card is always as tall as
  its tallest version, so flipping only changes each print's offset and opacity: the card
  **never flashes, shifts or resizes** and the thing under the pointer or finger stays put.
- **Browsing never drags the screen** — a pile is exactly as wide as an ordinary card, nothing inside it
  sticks out, and the gallery never grows a horizontal scrollbar; a vertical wheel still scrolls the
  gallery, and the horizontal gesture flips versions instead of being stolen by a pane pan.
- **Jump** — click one of the version numbers under the card to go straight to that version; its
  view / download / continue-editing / delete actions all act on it. Click "1" to go back to following
  the newest version, so a newly generated edit still arrives on the face of the pile.
- **Expand** — splits the lineage into ordinary cards, each with its own actions; "Collapse" piles them
  again.
- **Multi-select deletion** — the trash button in the gallery header opens a pick surface: every card
  becomes a selectable checkbox (a pile counts as one card and selects its whole lineage; expand the
  pile first to pick a single version). The toolbar above the grid shows how many records are
  selected, offers select-all / clear-selection, and "Delete selected" removes exactly those records.
  Escape leaves the mode, and while it is open the cards do not respond to view / download / continue
  editing, so a bulk delete cannot trigger anything else.

What used to look like a row of unrelated cards now reads as one result that got better.

Finished videos are excluded: upstream has no endpoint that edits or extends an existing video, and its
"reference video" input needs a publicly reachable URL and only the paid `agnes-video-2.5` accepts it,
so a finished video card offers download and delete only. A failed video can still be edited and retried.

## Install

**The user** installs from the DSH Desktop Client or Web UI **Plugins** manager. Once published, enter
the npm package name (e.g. `@skillre/dsh-plugin-agnes-studio@0.1.0`); before publication an absolute
path to a built `.tgz` works if the target client accepts that source.

After installing, the sidebar entry appears. Configure **providers and models** in
**Settings → Media Studio** (the plugin's own page); advanced options (`enableTools`, timeouts,
retries) remain editable through the plugin row's `config`.

### Configure providers and API keys

The plugin **never writes a key into its configuration**. Each provider stores only a **credential
reference name** (e.g. `ARK_API_KEY`); the value is resolved per operation, so a rotated key takes
effect without a restart:

1. the DSH credentials record for that reference (the Settings page's "Save key" writes here);
2. the same-name environment variable (good for CI and for keeping a key out of a conversation);
3. neither → the provider shows "No key", generation is refused and the error names the missing key.

The key is used on the Host only: it is never sent to the browser, never written into a generation
record, and never returned by a tool. Settings and tools only report `configured / source / masked`.

### Configure providers and models (DSH Settings)

Open **Settings → Media Studio** and you can:

- add/edit/disable/delete providers: driver (`agnes` / `ark` / `dashscope` / `openai` / `kling`),
  baseUrl, timeout, auth overrides, static headers, driver params;
- declare each provider's models: ID, kind, label, sizes, ratios, modes, durations, max references,
  extra request fields (JSON);
- set the default image/video model (qualified `provider/model` keys);
- **Test** locally (config + key state) or **Live test** against the real endpoint.

Saving takes effect **immediately without restarting the plugin**: running generations keep running,
and the panel picker plus the `media_image` / `media_video` tools switch to the new providers and
models. An empty list (or Reset) synthesizes the built-in Agnes configuration. A read-only profile is
reported in the page.

**Letting an agent configure it**: say "connect Volcengine Ark, key in ARK_API_KEY, use Seedream 4.0
for images". The agent calls `media_provider_list` → `media_provider_save` → `media_provider_test`
and reports the result. Prefer an environment variable over pasting a key into chat; the tool warns
that a pasted key lands in the conversation record.

## Configuration

All keys are optional and override the row's `config`:

| Key | Default | Meaning |
|---|---|---|
| `baseUrl` | `https://apihub.agnes-ai.com/v1` | Agnes API root, no trailing slash |
| `credentialRef` | `AGNES_API_KEY` | Credential record name |
| `apiKeyEnv` | `AGNES_API_KEY` | Environment fallback when the credential is empty |
| `dataDir` | `''` → `$DSH_HOME/agnes-studio` | Generation index and media directory (owned by this plugin) |
| `enableTools` | `true` | Register `media_image` / `media_video` (plus legacy aliases) and the `media_provider_*` tools |
| `providers` | `[]` | Multi-provider configuration (edit in Settings → Media Studio). Empty synthesizes the built-in Agnes provider from the legacy fields |
| `defaultImageModel` / `defaultVideoModel` | `''` | Qualified `provider/model` key; empty means the first available model |
| `models` | `[]` | **Legacy** single-vendor catalog; only read when `providers` is empty |
| `models` | `[]` → the five built-in models | Model catalog (**prefer Settings → Media Studio**); an empty array means the built-in catalog |
| `historyLimit` | `200` | How many generations to keep; oldest are evicted with their files |
| `imageTimeoutMs` | `360000` | Image timeout (upstream recommends 60–360 s) |
| `videoTimeoutMs` | `900000` | Whole video task timeout, including queue wait |
| `pollIntervalMs` | `2000` | Video poll interval |
| `retryAttempts` | `5` | Total tries for "Keep retrying", counting the first; `1` disables the loop |
| `retryBaseDelayMs` | `15000` | Delay before the second try; doubles per try |
| `retryMaxDelayMs` | `180000` | Ceiling for that backoff |

`dataDir` follows `$DSH_HOME` on purpose: a hard-coded `~/.dsh` would escape an isolated profile and
write into the user's real installation.

## Permissions and side effects

- **Network**: only `baseUrl` (default `apihub.agnes-ai.com`) and the media URLs it returns. A
  third-party CDN download does **not** carry the API key.
- **Files**: only `dataDir` — one `index.json` plus files under `media/`. File names are random
  UUIDs, and reads re-check the id shape, so path traversal is unreachable.
- **Secrets**: read from the credential service or the environment only; never logged, never stored
  in a generation record, never sent to the browser.
- **Browser**: the panel talks through DSH Connection's `/api` route, behind the same Host/Origin and
  session-auth fence; generated media is served through that same fence, not world-readable.

## Data and cleanup

Generations live in `$DSH_HOME/agnes-studio` (normally `~/.dsh/agnes-studio`):

```sh
# remove every generation and file (same as "Select all → Delete selected" in the panel)
rm -rf ~/.dsh/agnes-studio
```

Deleting one record, or a multi-selection, in the panel removes both the index entry and the file on
disk.

## Uninstall and rollback

See [UNINSTALL](UNINSTALL.md). Uninstalling does not delete `$DSH_HOME/agnes-studio`; remove it with
the command above if you no longer want the files.

## Background jobs and prompt optimization

- **Work runs on the Host, not in the panel.** A generation answers as soon as the job is registered;
  the task keeps running on the Host, so switching panels, navigating elsewhere, even reloading the
  whole page does not interrupt it. Coming back, a running job is read from the Host's
  `state.running` and shown again (progress bar and a cancel action); when it settles it becomes a
  result card. Previously the in-flight marker lived in the React tree, so the work continued but
  the panel showed nothing on return. A **new** generation takes a placeholder card in the gallery and
  a background banner above the form; a retry does not — see the next point.
- **Retry is a Host operation keyed by record id.** Clicking retry hands the record id to the Host,
  which re-runs **that record's own stored request** — it does not depend on anything the panel
  remembers, so retry keeps working after leaving, returning, or a full page reload (verified: a
  reload followed by retry still starts a job). A retry updates the row in place instead of adding
  one more failure per attempt. The progress is shown **inside that card itself** (spinner, "retrying;
  this record updates when it finishes", cancel) — no second "new task" card appears beside it waiting
  to merge, and the work is not repeated in the background banner.
- **Continuous retry: no endless clicking while the queue is full.** The free video queue answers
  "queue full" for minutes at a time, so a single manual retry usually hits the same wall. A retryable
  failed card therefore also offers "Keep retrying": the Host re-queues on its own backoff
  (15s → 30s → 60s → 120s → 180s, capped) for up to 5 attempts, and the card shows "Attempt 2 of 5"
  plus an "Auto-retrying in Ns" countdown. That wait lives on the **Host**, so closing the panel or
  reloading the page does not interrupt it. Only failures that can plausibly heal are retried (full
  queue, rate limit, 5xx, timeout, broken download); a bad parameter, an exhausted balance or a
  rejected key is reported after one try instead of burning the budget. The wait is cancellable, the
  final outcome writes exactly **one** record, and that record reports "N attempts". Tune it with
  `retryAttempts` / `retryBaseDelayMs` / `retryMaxDelayMs`; `retryAttempts: 1` turns the loop off and
  restores single-shot retry.
- **Continue editing and edit & retry.** "Continue editing" on a finished image fills the composer
  with that record's original request (prompt, model, resolution, ratio, references) and shows the
  source picture above the form. On submit the Host reads the stored bytes and inlines them as a
  `data:` URI reference, because the generated media is served behind same-origin authentication and
  upstream cannot fetch it — the browser only says which record to use. "Edit & retry" on a failed
  card restores the prompt and parameters only (a failed task produced no artifact), then re-runs as a
  new record. Neither action reuses the original record id: the original stays, the new record carries
  `derivedFrom` and the "From …" marker. If the source record is deleted before submitting, the Host
  refuses immediately with an explanation instead of leaving an unexplained failed card.
- **Prompt optimization.** The "Improve prompt" button calls the selected provider's text model when
  its driver implements one (the built-in `agnes` driver does, via `agnes-3.0-flash`). Other drivers
  hide the button. The rewrite is reversible with "Undo"; editing the text accepts it.
- **Cancel.** A running job can be cancelled from the panel and leaves no failure record behind.

## Known limitations

- Video is an **async** task: the Host polls upstream until it finishes. When the queue is full the
  API answers HTTP 503 `video_queue_full`; the panel says in as many words that this is an upstream
  concurrency limit rather than a problem with the request, and marks it retryable. Measured: this
  state can persist for several minutes — it is upstream queueing, not a plugin fault.
- References must be **publicly reachable** HTTPS URLs or `data:` URIs by default; localhost,
  private networks and plain HTTP are accepted only after a provider explicitly enables
  "allow private addresses" (for a local inference server).
- Exhausted balance/quota is mapped to a quota error that says the key itself may still be valid. Each
  vendor has its own free tier and billing, so its console is authoritative.
- **A finished video cannot be continued** in this release: video extension/remix is not implemented
  (vendors differ and most charge for it). A finished video offers download and delete; a failed video
  can still be edited and retried. Images can be continued.
- "Continue editing" inlines the stored picture as a `data:` URI reference, so the source never needs
  a public URL; the cost is a request body that grows with the source resolution (about 2 MiB at 1K,
  20 MiB+ at 4K). Upstream may reject an oversized request, which surfaces as an ordinary failure
  that can be retried at a lower resolution tier.
- `agnes-video-2.5-flash` accepts no reference video and at most 5 reference images (`2.5` takes 8).
- Generations are **local** and do not sync across machines; records past `historyLimit` are deleted.
- The panel runs one task at a time, so a double submit cannot double the cost or deepen the queue.
  The form stays disabled while a background job runs; cancel it from the panel to end it.
- The image viewer zooms **inside the panel** and never opens the system image viewer or a new
  window: generated media is stored locally behind session authentication, so handing it to an
  external program would both answer 401 and bypass DSH's window policy.
- One `dataDir` belongs to one plugin instance: index writes are serialized per handle, so two
  instances pointed at the same directory can still overwrite each other.
- Images enter the conversation as DSH attachments; a video returns a same-origin URL and the
  conversation names where to open it, rather than rendering a video block.
- Vendor model lists, parameter ceilings and pricing change upstream. The built-in drivers implement
  the 2026-12 documented/verified contract; entries marked UNVERIFIED in the plan need the vendor's
  docs before being relied on. A new vendor or protocol needs a new driver (or the 0.10 generic HTTP
  driver).

## Verification

- 333 offline tests (16 files): parameter validation, response parsing, error mapping, storage concurrency and
  eviction, route fencing, media-path shape, schema conformance, tool argument mapping, panel rendering
  (including a retry turning its own card into the progress card with no placeholder added; a finished
  image filling the composer and submitting as a symbolic reference; a failed record restored for
  adjustment; a finished video offering no continuation), the **version pile** (lineage collapsing into one card, a single record growing no pile
  chrome, a horizontal swipe flipping exactly one version and clamping at both ends instead of wrapping,
  a vertical wheel never flipping, the arrow keys and a horizontal drag flipping the same way, a version
  change adding/removing/reordering NO node at all (the structural guarantee against the old flicker),
  the rail jumping to a version and keeping it after the pointer leaves, the card's actions acting on the
  shown version, the fan never repeating the version on the face of the pile and swapping sides when an
  older version is committed, the newest and oldest versions staying reachable across every
  version-count × step combination, expanding into standalone cards and collapsing again, an orphaned
  continuation surviving its deleted source), **continuous retry** (only self-healing failures are
  retried, the budget ending in ONE record that reports its attempt count, single-shot behaviour without
  the flag, the wait publishing its next attempt time, and the wire fence accepting `retryAll`),
  image-viewer interaction, the background-job lifecycle (state reporting a running job, a background
  failure landing as a record, cancel leaving no record, dispose aborting every job, prompt
  optimization), and the SHIPPED client bundle (loaded and rendered through the real loader envelope).
- Packed tarball installed into a disposable isolated profile: `--dump-config` composition, bounded
  real startup, authenticated `/api` calls, a real image generation downloaded through the media
  route, records and files surviving a restart, and the file disappearing after deletion.
- Real headless Chrome driving the DSH Web app — 52 checks (the two retry, three continue-editing and
  twelve version-stack checks need a real API key; without one they are skipped and reported as such): sidebar entry, panel render, the
  two-pane layout (measured: both panes side by side, the composer not spanning the panel), the
  model-derived controls **and their shape** (four resolutions are a segmented control, eight ratios
  are chips), Flash narrowing the resolution list, the generate button reachable without scrolling,
  the gallery card with its uniform 4:3 thumbnail crop, the category filter actually changing the
  results, both themes following the host (measured surface and text colours), the image viewer
  (spans the viewport, zoom changes the measured layout, closes on Escape and on a backdrop click,
  does not close when the picture is clicked, steps through the gallery with the arrow keys and resets
  the zoom per picture, and returns focus to the control that opened it), the prompt optimizer being
  in place, no phantom in-flight UI while idle, **collapsing the composer** (the column disappears,
  the gallery header keeps one labelled expand button, no rail is left behind, and the gallery really
  grows from 728px to 1116px), **multi-select deletion** (cards become checkboxes, card actions are no
  longer clickable, select-all counts records rather than cards, and the commit empties both the index
  and the matching media files), the **settings page really scrolling** (the section is no longer clipped by a fixed
  height; the shell's own scroll pane moves from top to bottom and the save row becomes visible),
  and a **retry rendering in place** (the failed record's
  own card becomes the progress card, zero placeholder cards, no duplicated background banner, the
  card count unchanged, and the same record settling in its original slot), and **continue editing**
  (the prompt restored, the source thumbnail shown, the card count unchanged, the submit button
  reading "Generate edit"; submitting really runs a `data:` URI image-to-image generation, adds one
  card, marks the new card with its lineage, and the store keeps the symbolic reference and
  `derivedFrom`), and the **version pile** (a continuation settling into its source's stack rather than adding a sibling —
  card count unchanged, one pile, one fanned-out neighbour strip, two version numbers, a badge reporting
  two versions and lineage on the top card; NO pane in the panel may grow horizontal overflow and the
  stage is measured to be exactly as wide as the card — the machine-checkable form of "the whole screen
  moved with the swipe"; the strip is checked by SCREENSHOTTING its own column of pixels and requiring
  them to differ from the face of the pile, because hit testing cannot see a `pointer-events:none`
  decoration; the deal is checked by flipping with a real wheel gesture and sampling the computed
  transform on every animation frame, requiring at least one intermediate value, which a flat crossfade
  can never produce; a REAL horizontal wheel gesture then flips to the older version with the badge and
  rail following, and the card's and the picture's `getBoundingClientRect` must be identical before and
  after; swiping back restores the newest version with the same box; a REAL 130px pointer drag makes the
  deck follow the pointer, flips on release, does NOT open the viewer, clears its offset, and keeps the
  box constant; the arrow keys do the same; a vertical wheel must not flip (and must scroll the gallery
  when there is anything to scroll); clicking version "2" pins the older version
  with the badge and rail following, surviving the pointer leaving, keeping the card height, and moving
  the strip to the other side still painting its own picture; the pile re-rendered in the OTHER theme
  must keep a real, non-transparent strip — the earlier theme screenshot predates any pile, so this is
  the only place the dark pile is ever looked at; a deep SIX-version lineage is then seeded and the page
  reloaded, requiring all six rail numbers to render with none clipped out of the rail's box, the fan to
  stay capped at two strips, the badge to report six versions, the rail to reach the oldest version, and
  repeated real swipes to return to the newest version while the card's measured box stays identical.
Expand turning it into two standalone cards and Collapse restoring the stack). Evidence is
  in `docs/evidence/`.
- Real-key end-to-end runs (not in CI): submit an image, leave the panel, come back while it is still
  rendering and see it running, then watch it settle into a result card; the same running job is still
  shown as running after a **full page reload**, then settles into a result card; submit a video that
  fails, reload the whole page, click retry on the failed record, and see a real job start with the
  card count unchanged; click retry on a failed record and see the progress only inside that card
  (no extra "new task" card), then the same record turn into the generated result in its original
  slot — verified after a full page reload as well; click continue editing on a finished image, watch
  the composer fill in with its source, submit, and see upstream accept the inlined picture as a
  reference while the original card stays and the new card carries its lineage.

## Development

```sh
npm install
npm run check     # preview + typecheck + tests + publint + pack
npm pack
```

Isolated verification (**only an owned, disposable, non-Desktop profile**):

```sh
AGNES_API_KEY=... node scripts/verify-isolated.mjs ./skillre-dsh-plugin-agnes-studio-0.1.0.tgz
```

The script creates its own temporary DSH home, installs, starts, verifies, and in `finally` stops the
process, removes the directory and confirms cleanup.

## Bundle

- npm: `@skillre/dsh-plugin-agnes-studio`
- GitHub: `skillre/dsh-plugin-agnes-studio`
- Cordis row / plugin name: `skillre-agnes-studio`
- `package.json#dsh.bundle.patch` → `cordis.patch.yml`

## Display metadata

`locale/en.json` and `locale/zh.json` carry the card title and description; `icon.svg` is the icon.
All three ship in the package (`files` covers them, `exports` declares `"./locale/*.json"`).
