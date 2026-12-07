/**
 * Ark (火山方舟 / Volcengine Ark) driver.
 *
 * Ark speaks two different protocols behind one base URL:
 *
 * - Images are synchronous: `POST /images/generations` answers with
 *   `data[0].url` (or `data[0].b64_json`), exactly like the OpenAI shape. Seedream
 *   accepts a tier (`1K`/`2K`/`4K`) or an exact `WxH` in `size`, and defaults to
 *   a visible watermark, so the driver opts out explicitly.
 * - Videos are asynchronous: `POST /contents/generations/tasks` returns an `id`,
 *   and `GET /contents/generations/tasks/{id}` reports
 *   `queued|running|succeeded|failed|cancelled|expired` with the result at
 *   `content.video_url`. The prompt and the reference images share one `content`
 *   array, where the image role is what tells Ark whether a picture is a first
 *   frame, a last frame or a style reference.
 *
 * The driver owns only the protocol. Task lifecycle, retries, cancellation,
 * storage and history stay in the runtime (`DriverEnv` + `pollUntilDone`).
 */

import { decodeBase64 } from '../../agnes.js'
import type { ImageOutcome, VideoOutcome } from '../../agnes.js'
import { StudioError } from '../../errors.js'
import type { DriverAuthInfo, ImageRequest, MediaReference, ProviderModelConfig, VideoRequest } from '../../types.js'
import { authHeaders, withAuthQuery } from '../auth.js'
import { assertMedia, parseJson, requestText } from '../http.js'
import { pollUntilDone } from '../poll.js'
import type { PollProbe } from '../poll.js'
import type { DriverEnv, MediaDriver, ProviderClient } from '../types.js'

/** Driver id stored in configuration. */
export const ARK_DRIVER_ID = 'ark'

/** Human label used by default and by user-facing failures. */
const ARK_LABEL = '火山方舟'

/** Auth shape: a plain bearer key, with a custom header as the escape hatch. */
const ARK_AUTH: DriverAuthInfo = {
  defaultKind: 'bearer',
  supported: ['bearer', 'header'],
  secretRoles: ['apiKey'],
}

const ARK_DEFAULT_BASE_URL = 'https://ark.cn-beijing.volces.com/api/v3'
const ARK_DEFAULT_TIMEOUT_MS = 900_000

/** A submit is one short round trip; the paid-for work happens while polling. */
const SUBMIT_TIMEOUT_MS = 120_000
/** One status probe is cheap; a hung probe should not consume the whole budget. */
const POLL_TIMEOUT_MS = 60_000
/** Reading the model list must never stall the Settings page. */
const MODELS_TIMEOUT_MS = 30_000

/** Aspect ratios Seedream and Seedance both accept. */
const ARK_RATIOS = ['1:1', '4:3', '3:4', '16:9', '9:16', '2:3', '3:2', '21:9'] as const

/**
 * Seed models offered by the add-provider wizard.
 *
 * Note: model ids are editable defaults, not hard requirements — a user may
 * point the same driver at another Ark model (an endpoint id or a newer seed
 * model) by editing the model list.
 */
const ARK_IMAGE_MODEL: ProviderModelConfig = {
  id: 'doubao-seedream-4-0-250828',
  kind: 'image',
  label: 'Seedream 4.0',
  note: '字节跳动最新一代图像模型：支持文生图与多图参考，输出 1K–4K。',
  sizes: ['1K', '2K', '4K'],
  ratios: [...ARK_RATIOS],
  modes: [],
  seconds: [],
  maxImages: 8,
  supportsVideoReference: false,
  supportsAudioReference: false,
  extra: '',
}

const ARK_VIDEO_MODEL: ProviderModelConfig = {
  id: 'doubao-seedance-1-0-pro-250528',
  kind: 'video',
  label: 'Seedance 1.0 Pro',
  note: '字节跳动视频模型：文生视频、首帧/尾帧与参考图驱动，480p–1080p。',
  sizes: ['480p', '720p', '1080p'],
  ratios: [...ARK_RATIOS],
  modes: ['text', 'image', 'keyframe'],
  seconds: [3, 5, 10],
  maxImages: 2,
  supportsVideoReference: false,
  supportsAudioReference: false,
  extra: '',
}

/** Join one API path onto the configured base URL, honouring query auth. */
function apiUrl(env: DriverEnv, path: string): string {
  const base = env.provider.baseUrl.replace(/\/+$/, '')
  return withAuthQuery(`${base}${path}`, env.provider, env.secrets, ARK_AUTH)
}

/** Static provider headers plus the auth header for one request. */
function requestHeaders(env: DriverEnv): Record<string, string> {
  return { ...env.provider.headers, ...authHeaders(env.provider, env.secrets, ARK_AUTH) }
}

/** Options for the shared bounded downloader, forwarding caller cancellation. */
function downloadOptions(env: DriverEnv, timeoutMs: number): { readonly timeoutMs: number; readonly signal?: AbortSignal } {
  return env.signal === undefined ? { timeoutMs } : { timeoutMs, signal: env.signal }
}

/**
 * Normalize the image `size` field.
 *
 * The studio exposes tiers, but a hand-edited model list (or a gateway) may use
 * an exact `WxH`; both are legal Ark values, so the driver only fixes the
 * separator and the tier casing and passes the rest through.
 */
function normalizeImageSize(size: string): string {
  const trimmed = size.trim()
  const exact = /^(\d{1,5})\s*[*xX]\s*(\d{1,5})$/.exec(trimmed)
  if (exact !== null) return `${exact[1] ?? ''}x${exact[2] ?? ''}`
  const tier = /^([124])k$/i.exec(trimmed)
  if (tier !== null) return `${tier[1] ?? ''}K`
  return trimmed
}

/**
 * The optional image seed.
 *
 * `ImageRequest` does not declare a seed field (unlike `VideoRequest`), but the
 * runtime may forward one in an extended request; reading it structurally keeps
 * the interface untouched while still emitting `seed` when it is present.
 */
function imageSeed(request: ImageRequest): number | undefined {
  const value = (request as ImageRequest & { readonly seed?: unknown }).seed
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : undefined
}

/**
 * Collect the public image URLs from a request's references.
 *
 * A stored reference must already have been inlined by the runtime; seeing one
 * here means the request would go out with no picture at all, so it is refused
 * instead of silently dropping the reference.
 */
function referenceImageUrls(references: readonly MediaReference[], label: string): string[] {
  const urls: string[] = []
  for (const reference of references) {
    if (reference.kind !== 'image') continue
    if (typeof reference.url === 'string' && reference.url !== '') {
      urls.push(reference.url)
      continue
    }
    throw new StudioError('invalid-reference', `${label} 的参考图还没有被解析成可发送的地址。`)
  }
  return urls
}

/**
 * Merge the model-level `extra` object at the end of a request body.
 *
 * `extra` may add any upstream field (`seed`, `watermark`, `sequential_image_generation`, …)
 * but must never rewrite the fields the driver owns, so those are restored after
 * the spread.
 */
function mergeExtra(
  base: Record<string, unknown>,
  extra: Readonly<Record<string, unknown>>,
  protectedKeys: readonly string[],
): Record<string, unknown> {
  if (Object.keys(extra).length === 0) return base
  const merged: Record<string, unknown> = { ...base, ...extra }
  for (const key of protectedKeys) {
    if (Object.prototype.hasOwnProperty.call(base, key)) merged[key] = base[key]
  }
  return merged
}

/** Decode a `data:` URI into bytes; some gateways inline the image this way. */
function decodeDataUri(locator: string, label: string): Uint8Array {
  const comma = locator.indexOf(',')
  if (comma < 0) throw new StudioError('upstream-failed', `${label} 返回了无法识别的内联图片数据。`)
  const meta = locator.slice(0, comma)
  if (!/;base64$/i.test(meta)) {
    throw new StudioError('upstream-failed', `${label} 返回了不支持的内联图片编码（只接受 base64）。`)
  }
  return decodeBase64(locator.slice(comma + 1))
}

/** Turn one result locator into bytes, downloading it unless it is inline. */
async function fetchImageLocator(env: DriverEnv, locator: string): Promise<Uint8Array> {
  if (/^data:/i.test(locator)) return decodeDataUri(locator, env.provider.label)
  return env.download(locator, downloadOptions(env, env.imageTimeoutMs))
}

/** One entry of an Ark image response, narrowed to what is used. */
interface ArkImageEntry {
  readonly url?: string
  readonly b64?: string
  readonly upstreamId?: string
}

/** Read `data[0]`, tolerating a missing/odd shape with an actionable error. */
function parseImageEntry(text: string, label: string): ArkImageEntry {
  const record = parseJson<Record<string, unknown>>(text, label)
  const data = record['data']
  const first = Array.isArray(data) && data.length > 0 && data[0] !== null && typeof data[0] === 'object'
    ? (data[0] as Record<string, unknown>)
    : undefined
  if (first === undefined) throw new StudioError('upstream-failed', `${label} 没有返回任何图片。`)
  const b64 = typeof first['b64_json'] === 'string' && first['b64_json'] !== '' ? first['b64_json'] : undefined
  const url = typeof first['url'] === 'string' && first['url'] !== '' ? first['url'] : undefined
  if (b64 === undefined && url === undefined) {
    throw new StudioError('upstream-failed', `${label} 没有返回图片地址或图片数据。`)
  }
  const id = typeof first['id'] === 'string' && first['id'] !== '' ? first['id'] : undefined
  return {
    ...(url === undefined ? {} : { url }),
    ...(b64 === undefined ? {} : { b64 }),
    ...(id === undefined ? {} : { upstreamId: id }),
  }
}

/** Extract the result video URL out of a task body, tolerating the known shapes. */
function resultVideoUrl(record: Record<string, unknown>): string | undefined {
  const content = record['content']
  if (content !== null && typeof content === 'object') {
    const nested = (content as Record<string, unknown>)['video_url']
    if (typeof nested === 'string' && nested !== '') return nested
  }
  const direct = record['video_url']
  if (typeof direct === 'string' && direct !== '') return direct
  // Some gateways wrap the payload in `data`.
  const data = record['data']
  if (data !== null && typeof data === 'object') {
    const wrapped = resultVideoUrl(data as Record<string, unknown>)
    if (wrapped !== undefined) return wrapped
  }
  return undefined
}

/** Pull a human-readable failure message out of one task body. */
function taskError(record: Record<string, unknown>): string {
  const error = record['error']
  if (typeof error === 'string' && error.trim() !== '') return error.trim().slice(0, 300)
  if (error !== null && typeof error === 'object') {
    const message = (error as Record<string, unknown>)['message']
    if (typeof message === 'string' && message.trim() !== '') return message.trim().slice(0, 300)
  }
  return '上游没有给出失败原因。'
}

/** Translate one Ark task body into a poll result. */
function parseTaskProbe(record: Record<string, unknown>, label: string): PollProbe {
  const raw = record['status']
  const status = typeof raw === 'string' && raw !== '' ? raw : 'unknown'
  if (status === 'succeeded') return { status, done: true }
  if (status === 'failed' || status === 'cancelled' || status === 'expired') {
    const reason = status === 'cancelled' ? '任务已取消' : status === 'expired' ? '任务已过期' : '任务失败'
    return {
      status,
      done: false,
      failed: new StudioError('upstream-failed', `${label} 视频${reason}：${taskError(record)}`),
    }
  }
  // queued / running / unknown: keep waiting until the shared deadline.
  return { status, done: false }
}

/** Read the created task id; `id` is the documented field. */
function parseTaskId(text: string, label: string): string {
  const record = parseJson<Record<string, unknown>>(text, label)
  const id = record['id']
  if (typeof id === 'string' && id !== '') return id
  // A gateway may answer with the task id under its legacy name.
  const legacy = record['task_id']
  if (typeof legacy === 'string' && legacy !== '') return legacy
  throw new StudioError('upstream-failed', `${label} 没有返回视频任务 id。`)
}

/** Create the Ark driver. */
export function createArkDriver(): MediaDriver {
  return {
    id: ARK_DRIVER_ID,
    label: ARK_LABEL,
    kinds: ['image', 'video'],
    auth: ARK_AUTH,
    defaultBaseUrl: ARK_DEFAULT_BASE_URL,
    defaultTimeoutMs: ARK_DEFAULT_TIMEOUT_MS,
    defaultModels: [ARK_IMAGE_MODEL, ARK_VIDEO_MODEL],
    createClient(env: DriverEnv): ProviderClient {
      /** The upstream model list, never throwing (the Settings page calls it). */
      const listModels = async (): Promise<{ models: readonly string[]; error?: string }> => {
        const label = env.provider.label
        try {
          const { text } = await requestText(env, {
            method: 'GET',
            url: apiUrl(env, '/models'),
            headers: requestHeaders(env),
            timeoutMs: MODELS_TIMEOUT_MS,
          })
          const record = parseJson<Record<string, unknown>>(text, label)
          const data = record['data']
          const entries = Array.isArray(data) ? data : Array.isArray(record['models']) ? record['models'] : undefined
          if (entries === undefined) return { models: [], error: `${label} 返回的模型目录格式无法识别。` }
          const models: string[] = []
          for (const entry of entries) {
            if (entry === null || typeof entry !== 'object') continue
            const id = (entry as Record<string, unknown>)['id']
            if (typeof id === 'string' && id !== '') models.push(id)
          }
          return { models }
        } catch (error) {
          return { models: [], error: error instanceof Error ? error.message : `无法读取 ${label} 的模型目录。` }
        }
      }

      return {
        listModels,

        async generateImage(request: ImageRequest): Promise<ImageOutcome> {
          const label = env.provider.label
          const body: Record<string, unknown> = {
            model: request.model,
            prompt: request.prompt,
            size: normalizeImageSize(request.size),
            watermark: false,
            response_format: 'url',
          }
          const seed = imageSeed(request)
          if (seed !== undefined) body['seed'] = seed
          const images = referenceImageUrls(request.references, label)
          if (images.length > 0) body['image'] = images
          const { text } = await requestText(env, {
            method: 'POST',
            url: apiUrl(env, '/images/generations'),
            headers: requestHeaders(env),
            body: mergeExtra(body, env.extra, ['model', 'prompt']),
            timeoutMs: env.imageTimeoutMs,
          })
          const entry = parseImageEntry(text, label)
          // Base64 wins when both are present: it skips a second network hop.
          const bytes = entry.b64 !== undefined
            ? decodeBase64(entry.b64)
            : await fetchImageLocator(env, entry.url ?? '')
          const checked = assertMedia(bytes, 'image', label)
          return {
            bytes: checked.bytes,
            mediaType: checked.mediaType,
            ...(entry.upstreamId === undefined ? {} : { upstreamId: entry.upstreamId }),
          }
        },

        async generateVideo(request: VideoRequest): Promise<VideoOutcome> {
          const label = env.provider.label
          const content: Record<string, unknown>[] = [{ type: 'text', text: request.prompt }]
          const addFrame = (url: string | undefined, role: 'first_frame' | 'last_frame'): void => {
            if (typeof url !== 'string' || url === '') return
            content.push({ type: 'image_url', image_url: { url }, role })
          }
          addFrame(request.firstFrame, 'first_frame')
          addFrame(request.lastFrame, 'last_frame')
          for (const url of referenceImageUrls(request.references, label)) {
            content.push({ type: 'image_url', image_url: { url }, role: 'reference_image' })
          }
          const body: Record<string, unknown> = { model: request.model, content }
          if (request.ratio.trim() !== '') body['ratio'] = request.ratio
          if (request.size.trim() !== '') body['resolution'] = request.size.toLowerCase()
          if (Number.isFinite(request.seconds) && request.seconds > 0) body['duration'] = request.seconds
          if (request.seed !== undefined) body['seed'] = request.seed
          const { text } = await requestText(env, {
            method: 'POST',
            url: apiUrl(env, '/contents/generations/tasks'),
            headers: requestHeaders(env),
            body: mergeExtra(body, env.extra, ['model', 'content']),
            timeoutMs: SUBMIT_TIMEOUT_MS,
          })
          const taskId = parseTaskId(text, label)
          let resultUrl: string | undefined
          await pollUntilDone(env, {
            label: `${label} 视频任务（${taskId}）`,
            intervalMs: env.pollIntervalMs,
            timeoutMs: env.provider.timeoutMs,
            probe: async (): Promise<PollProbe> => {
              const polled = await requestText(env, {
                method: 'GET',
                url: apiUrl(env, `/contents/generations/tasks/${encodeURIComponent(taskId)}`),
                headers: requestHeaders(env),
                timeoutMs: POLL_TIMEOUT_MS,
              })
              const record = parseJson<Record<string, unknown>>(polled.text, label)
              const probe = parseTaskProbe(record, label)
              if (probe.done) resultUrl = resultVideoUrl(record)
              return probe
            },
          })
          if (resultUrl === undefined || resultUrl === '') {
            throw new StudioError('upstream-failed', `${label} 的视频任务已完成，但没有返回可下载地址。`, { taskId })
          }
          const bytes = await env.download(resultUrl, downloadOptions(env, env.videoTimeoutMs))
          const checked = assertMedia(bytes, 'video', label)
          return { bytes: checked.bytes, mediaType: checked.mediaType, upstreamId: taskId }
        },

        async probe(): Promise<{ ok: boolean; message: string }> {
          const listed = await listModels()
          if (listed.error !== undefined) return { ok: false, message: listed.error }
          return { ok: true, message: `已连接 ${env.provider.label}（${listed.models.length} 个模型）。` }
        },
      }
    },
  }
}
