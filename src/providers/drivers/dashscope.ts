/**
 * DashScope (阿里云百炼) driver.
 *
 * Two different Wan protocols live behind the same base URL:
 *
 * - Images are synchronous: `POST /services/aigc/multimodal-generation/generation`
 *   takes an OpenAI-style `input.messages` array where the prompt is one
 *   `{text}` entry and each reference image is one `{image}` entry, plus
 *   `parameters.size` in DashScope's `W*H` form. The answer carries the result URL
 *   inside `output.choices[0].message.content[].image`.
 * - Videos are asynchronous: `POST /services/aigc/video-generation/video-synthesis`
 *   must be told `X-DashScope-Async: enable` (a synchronous call is rejected),
 *   returns `output.task_id`, and is polled through `GET /tasks/{id}` until
 *   `output.task_status` settles. `output.video_url` is the downloadable result.
 *
 * Model ids below are editable seed defaults chosen from the 2026 Wan 2.5 line;
 * a user may point the driver at any model id their account can call.
 */

import { StudioError } from '../../errors.js'
import type { DriverAuthInfo, ImageRequest, MediaReference, ProviderModelConfig, VideoRequest } from '../../types.js'
import { decodeBase64 } from '../../agnes.js'
import type { ImageOutcome, VideoOutcome } from '../../agnes.js'
import { authHeaders, withAuthQuery } from '../auth.js'
import { assertMedia, parseJson, requestText } from '../http.js'
import { pollUntilDone } from '../poll.js'
import type { PollProbe } from '../poll.js'
import type { DriverEnv, MediaDriver, ProviderClient } from '../types.js'

/** Driver id stored in configuration. */
export const DASHSCOPE_DRIVER_ID = 'dashscope'

/** Human label used by default and by user-facing failures. */
const DASHSCOPE_LABEL = '阿里云百炼'

/** Auth shape: a plain bearer key, with a custom header as the escape hatch. */
const DASHSCOPE_AUTH: DriverAuthInfo = {
  defaultKind: 'bearer',
  supported: ['bearer', 'header'],
  secretRoles: ['apiKey'],
}

const DASHSCOPE_DEFAULT_BASE_URL = 'https://dashscope.aliyuncs.com/api/v1'
const DASHSCOPE_DEFAULT_TIMEOUT_MS = 900_000

/** A submit is one short round trip; the paid-for work happens while polling. */
const SUBMIT_TIMEOUT_MS = 120_000
/** One status probe is cheap; a hung probe should not consume the whole budget. */
const POLL_TIMEOUT_MS = 60_000

/**
 * Seed models offered by the add-provider wizard.
 *
 * These are editable defaults, not hard requirements. DashScope's image API
 * takes an exact `W*H` size (not a tier), which is why the image model declares
 * `W*H` strings while the video model keeps the `720P`/`1080P` tiers.
 */
const DASHSCOPE_IMAGE_MODEL: ProviderModelConfig = {
  id: 'wan2.5-t2i-preview',
  kind: 'image',
  label: '通义万相 2.5',
  note: '阿里云通义万相 2.5 文生图：支持多图参考，尺寸用 W*H（如 1024*1024）。',
  sizes: ['1024*1024', '1280*1280', '1440*1440'],
  ratios: ['1:1'],
  modes: [],
  seconds: [],
  maxImages: 4,
  supportsVideoReference: false,
  supportsAudioReference: false,
  extra: '',
}

const DASHSCOPE_VIDEO_MODEL: ProviderModelConfig = {
  id: 'wan2.5-t2v-preview',
  kind: 'video',
  label: '万相视频 2.5',
  note: '阿里云万相视频 2.5：文生视频与首帧图生视频，720P/1080P，5/10 秒。',
  sizes: ['720P', '1080P'],
  ratios: ['16:9', '9:16', '1:1', '4:3', '3:4'],
  modes: ['text', 'image'],
  seconds: [5, 10],
  maxImages: 1,
  supportsVideoReference: false,
  supportsAudioReference: false,
  extra: '',
}

/** Join one API path onto the configured base URL, honouring query auth. */
function apiUrl(env: DriverEnv, path: string): string {
  const base = env.provider.baseUrl.replace(/\/+$/, '')
  return withAuthQuery(`${base}${path}`, env.provider, env.secrets, DASHSCOPE_AUTH)
}

/** Static provider headers plus the auth header for one request. */
function requestHeaders(env: DriverEnv): Record<string, string> {
  return { ...env.provider.headers, ...authHeaders(env.provider, env.secrets, DASHSCOPE_AUTH) }
}

/** Options for the shared bounded downloader, forwarding caller cancellation. */
function downloadOptions(env: DriverEnv, timeoutMs: number): { readonly timeoutMs: number; readonly signal?: AbortSignal } {
  return env.signal === undefined ? { timeoutMs } : { timeoutMs, signal: env.signal }
}

/** Normalize the image `size` into DashScope's exact `W*H` form. */
function normalizeImageSize(size: string): string {
  const trimmed = size.trim()
  const exact = /^(\d{1,5})\s*[xX*]\s*(\d{1,5})$/.exec(trimmed)
  if (exact !== null) return `${exact[1] ?? ''}*${exact[2] ?? ''}`
  return trimmed.replace(/x/gi, '*')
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

/** Decode a `data:` URI into bytes; some responses inline the image this way. */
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

/** Read the first image URL out of the three documented answer shapes. */
function parseImageUrl(text: string, label: string): string {
  const record = parseJson<Record<string, unknown>>(text, label)
  const output = record['output']
  if (output !== null && typeof output === 'object') {
    const payload = output as Record<string, unknown>
    const choices = payload['choices']
    if (Array.isArray(choices)) {
      for (const choice of choices) {
        if (choice === null || typeof choice !== 'object') continue
        const message = (choice as Record<string, unknown>)['message']
        if (message === null || typeof message !== 'object') continue
        const content = (message as Record<string, unknown>)['content']
        if (!Array.isArray(content)) continue
        for (const entry of content) {
          if (entry === null || typeof entry !== 'object') continue
          const image = (entry as Record<string, unknown>)['image']
          if (typeof image === 'string' && image !== '') return image
        }
      }
    }
    const results = payload['results']
    if (Array.isArray(results) && results.length > 0) {
      const first = results[0]
      if (first !== null && typeof first === 'object') {
        const url = (first as Record<string, unknown>)['url']
        if (typeof url === 'string' && url !== '') return url
      }
    }
  }
  const data = record['data']
  if (Array.isArray(data) && data.length > 0) {
    const first = data[0]
    if (first !== null && typeof first === 'object') {
      const url = (first as Record<string, unknown>)['url']
      if (typeof url === 'string' && url !== '') return url
    }
  }
  throw new StudioError('upstream-failed', `${label} 没有返回任何图片。`)
}

/** Read the created async task id; `output.task_id` is the documented field. */
function parseTaskId(text: string, label: string): string {
  const record = parseJson<Record<string, unknown>>(text, label)
  const output = record['output']
  if (output !== null && typeof output === 'object') {
    const nested = (output as Record<string, unknown>)['task_id']
    if (typeof nested === 'string' && nested !== '') return nested
  }
  const legacy = record['task_id']
  if (typeof legacy === 'string' && legacy !== '') return legacy
  throw new StudioError('upstream-failed', `${label} 没有返回异步任务 id。`)
}

/** The `output` object of a task body, or an empty record. */
function outputOf(record: Record<string, unknown>): Record<string, unknown> {
  const output = record['output']
  return output !== null && typeof output === 'object' ? (output as Record<string, unknown>) : {}
}

/** Pull a human-readable failure message out of one task body. */
function taskError(output: Record<string, unknown>): string {
  const message = output['message']
  if (typeof message === 'string' && message.trim() !== '') return message.trim().slice(0, 300)
  const code = output['code']
  if (typeof code === 'string' && code.trim() !== '') return code.trim().slice(0, 300)
  return '上游没有给出失败原因。'
}

/** The downloadable video URL of a succeeded task. */
function resultVideoUrl(output: Record<string, unknown>): string | undefined {
  const direct = output['video_url']
  if (typeof direct === 'string' && direct !== '') return direct
  // Some Wan responses publish the result in `results[].url`.
  const results = output['results']
  if (Array.isArray(results) && results.length > 0) {
    const first = results[0]
    if (first !== null && typeof first === 'object') {
      const url = (first as Record<string, unknown>)['url']
      if (typeof url === 'string' && url !== '') return url
    }
  }
  return undefined
}

/** Translate one DashScope task body into a poll result. */
function parseTaskProbe(output: Record<string, unknown>, label: string): PollProbe {
  const raw = output['task_status']
  const status = typeof raw === 'string' && raw !== '' ? raw.toUpperCase() : 'UNKNOWN'
  if (status === 'SUCCEEDED') return { status, done: true }
  if (status === 'FAILED' || status === 'CANCELED' || status === 'UNKNOWN') {
    const reason = status === 'CANCELED' ? '任务已取消' : status === 'UNKNOWN' ? '任务状态未知' : '任务失败'
    return {
      status,
      done: false,
      failed: new StudioError('upstream-failed', `${label} 视频${reason}：${taskError(output)}`),
    }
  }
  // PENDING / RUNNING: keep waiting until the shared deadline.
  return { status, done: false }
}

/** Create the DashScope driver. */
export function createDashscopeDriver(): MediaDriver {
  return {
    id: DASHSCOPE_DRIVER_ID,
    label: DASHSCOPE_LABEL,
    kinds: ['image', 'video'],
    auth: DASHSCOPE_AUTH,
    defaultBaseUrl: DASHSCOPE_DEFAULT_BASE_URL,
    defaultTimeoutMs: DASHSCOPE_DEFAULT_TIMEOUT_MS,
    defaultModels: [DASHSCOPE_IMAGE_MODEL, DASHSCOPE_VIDEO_MODEL],
    createClient(env: DriverEnv): ProviderClient {
      return {
        async generateImage(request: ImageRequest): Promise<ImageOutcome> {
          const label = env.provider.label
          const content: Record<string, unknown>[] = [{ text: request.prompt }]
          for (const url of referenceImageUrls(request.references, label)) content.push({ image: url })
          // `extra` lands inside `parameters` (where DashScope expects request
          // fields such as `prompt_extend` / `watermark`); the envelope keys the
          // driver owns are outside the spread and cannot be overwritten.
          const parameters: Record<string, unknown> = { size: normalizeImageSize(request.size), n: 1, ...env.extra }
          const body: Record<string, unknown> = {
            model: request.model,
            input: { messages: [{ role: 'user', content }] },
            parameters,
          }
          const { text } = await requestText(env, {
            method: 'POST',
            url: apiUrl(env, '/services/aigc/multimodal-generation/generation'),
            headers: requestHeaders(env),
            body,
            timeoutMs: env.imageTimeoutMs,
          })
          const locator = parseImageUrl(text, label)
          const bytes = await fetchImageLocator(env, locator)
          const checked = assertMedia(bytes, 'image', label)
          return { bytes: checked.bytes, mediaType: checked.mediaType }
        },

        async generateVideo(request: VideoRequest): Promise<VideoOutcome> {
          const label = env.provider.label
          const input: Record<string, unknown> = { prompt: request.prompt }
          // Wan takes a single first-frame image; the named frame slot wins, then
          // the first image reference (the runtime validates the mode).
          const firstImage = request.firstFrame ?? referenceImageUrls(request.references, label)[0]
          if (typeof firstImage === 'string' && firstImage !== '') input['img_url'] = firstImage
          const parameters: Record<string, unknown> = {
            ...(request.size.trim() === '' ? {} : { resolution: request.size }),
            ...(request.ratio.trim() === '' ? {} : { ratio: request.ratio }),
            ...(Number.isFinite(request.seconds) && request.seconds > 0 ? { duration: request.seconds } : {}),
            ...env.extra,
          }
          const body: Record<string, unknown> = { model: request.model, input, parameters }
          const { text } = await requestText(env, {
            method: 'POST',
            url: apiUrl(env, '/services/aigc/video-generation/video-synthesis'),
            headers: { ...requestHeaders(env), 'X-DashScope-Async': 'enable' },
            body,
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
                url: apiUrl(env, `/tasks/${encodeURIComponent(taskId)}`),
                headers: requestHeaders(env),
                timeoutMs: POLL_TIMEOUT_MS,
              })
              const record = parseJson<Record<string, unknown>>(polled.text, label)
              const probe = parseTaskProbe(outputOf(record), label)
              if (probe.done) resultUrl = resultVideoUrl(outputOf(record))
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

        // DashScope exposes no small, stable model-catalog endpoint (the model
        // list lives in the account console), so neither `listModels` nor
        // `probe` is implemented: the Settings page shows "not supported"
        // rather than reporting a healthy account from a guessed URL.
      }
    },
  }
}
