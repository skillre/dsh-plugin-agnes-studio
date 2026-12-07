/**
 * Kling (可灵) driver.
 *
 * Two things make this vendor different from every Bearer-based provider:
 *
 * 1. Auth is a per-request HS256 JWT signed from an Access Key + Secret Key. The
 *    token lives 30 minutes; a long video poll can outlast it, so a token must
 *    never be cached — `signHeaders()` is called INSIDE every request and every
 *    poll probe.
 * 2. Business errors arrive as HTTP 200 with `{code, message, data}`. `code !== 0`
 *    is a failure even though the transport said 200, so every response goes
 *    through `unwrapEnvelope()` before a field is read.
 *
 * Both endpoints share the same task lifecycle: submit → poll `task_status`
 * (`submitted|processing|succeed|failed`) → download the result URL.
 *
 * UNVERIFIED (2026-12 API surface):
 * - Image models take `resolution: 1k|2k` plus `aspect_ratio`, and `n` is always 1.
 * - Video models take `mode: std|pro`, `duration: "5"|"10"`, `aspect_ratio`; the
 *   documented v2 raw API has no `resolution` field for video, so the normalized
 *   `size` value is NOT sent (the model still declares it for the UI picker).
 * - `image2video` accepts `image` (first frame) only; a last frame would need
 *   `image_tail`, which is intentionally refused instead of silently dropped.
 * - Kling accepts a public image URL for `image`; whether it accepts a `data:`
 *   URI for a re-used stored artifact is unverified.
 *
 * Note for the catalog owner: both default models share the raw model id
 * `kling-v2-1` because Kling namespaces image and video models separately, but
 * `normalizeProviderModels()` dedupes fallback entries by `id` alone — so only
 * the first default model survives as a fallback. Add the second one explicitly
 * in Settings (or split the ids) until the catalog dedupes by `id + kind`.
 */

import type { ImageOutcome, VideoOutcome } from '../../agnes.js'
import { StudioError } from '../../errors.js'
import type { DriverAuthInfo, ImageRequest, MediaReference, ProviderModelConfig, VideoRequest } from '../../types.js'
import { authHeaders } from '../auth.js'
import { assertMedia, parseJson, requestText } from '../http.js'
import { pollUntilDone } from '../poll.js'
import type { DriverEnv, MediaDriver, ProviderClient } from '../types.js'

/** Driver id stored in configuration. */
export const KLING_DRIVER_ID = 'kling'

/** The driver's authentication shape: a self-signed per-call JWT. */
const KLING_AUTH: DriverAuthInfo = {
  defaultKind: 'jwt-hmac',
  supported: ['jwt-hmac', 'bearer', 'header'],
  secretRoles: ['apiKey', 'secretKey'],
}

/**
 * Request-owned fields a model-level `extra` may never overwrite (same contract
 * as the OpenAI driver: `extra` is merged last, but never for identity fields).
 */
const RESERVED_FIELDS: readonly string[] = ['model', 'model_name', 'prompt', 'content', 'input', 'task_id']

/** The models pre-filled by the add-provider wizard. */
const DEFAULT_MODELS: readonly ProviderModelConfig[] = [
  {
    id: 'kling-v2-1',
    kind: 'image',
    label: '可灵图像 2.1',
    note: '可灵图像：resolution 用 1k/2k，aspect_ratio 决定比例，一次一张。',
    sizes: ['1k', '2k'],
    ratios: ['16:9', '9:16', '1:1', '4:3', '3:4', '3:2', '2:3'],
    modes: [],
    seconds: [],
    maxImages: 2,
    supportsVideoReference: false,
    supportsAudioReference: false,
    extra: '',
  },
  {
    id: 'kling-v2-1',
    kind: 'video',
    label: '可灵视频 2.1',
    note: '可灵视频：5/10 秒，mode 默认 pro；image2video 用首帧图。',
    sizes: ['1k', '2k'],
    ratios: ['16:9', '9:16', '1:1', '4:3', '3:4', '3:2', '2:3'],
    modes: ['text', 'image'],
    seconds: [5, 10],
    maxImages: 1,
    supportsVideoReference: false,
    supportsAudioReference: false,
    extra: '',
  },
]

/** The `{code, message, data}` body Kling answers with, parsed defensively. */
interface Envelope {
  readonly root: Record<string, unknown>
  readonly data: Record<string, unknown>
}

/** Whether an unknown value is a plain JSON object. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** Copy `extra` without the fields the request itself owns. */
function extraFields(extra: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const result: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(extra)) {
    if (RESERVED_FIELDS.includes(key)) continue
    result[key] = value
  }
  return result
}

/** Kling's `negative_prompt` has no normalized request field; it comes from extra. */
function negativePromptOf(extra: Readonly<Record<string, unknown>>): string {
  const value = extra['negative_prompt']
  return typeof value === 'string' ? value.trim() : ''
}

/** The `data.task_status` string, defaulted so a malformed body keeps polling. */
function taskStatusOf(data: Record<string, unknown>): string {
  const value = data['task_status']
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : 'unknown'
}

/** The most specific failure sentence Kling put in `data`. */
function failureDetailOf(data: Record<string, unknown>): string {
  const result = data['task_result']
  const candidates = [data['task_status_msg'], data['message'], isRecord(result) ? result['message'] : undefined]
  for (const candidate of candidates) {
    if (isRecord(candidate)) {
      const message = candidate['message']
      if (typeof message === 'string' && message.trim() !== '') return message.trim().slice(0, 300)
    } else if (typeof candidate === 'string' && candidate.trim() !== '') {
      return candidate.trim().slice(0, 300)
    }
  }
  return ''
}

/** The first result URL inside `data.task_result.<collection>[0].url`. */
function firstResultUrlOf(data: Record<string, unknown>, collection: 'images' | 'videos'): string | undefined {
  const result = data['task_result']
  if (!isRecord(result)) return undefined
  const list = result[collection]
  if (!Array.isArray(list) || list.length === 0) return undefined
  const first = list[0]
  if (!isRecord(first)) return undefined
  const url = first['url']
  return typeof url === 'string' && url.trim() !== '' ? url.trim() : undefined
}

/** Create the Kling driver. */
export function createKlingDriver(): MediaDriver {
  return {
    id: KLING_DRIVER_ID,
    label: '可灵',
    kinds: ['image', 'video'],
    auth: KLING_AUTH,
    defaultBaseUrl: 'https://api.klingai.com',
    defaultTimeoutMs: 900_000,
    defaultModels: DEFAULT_MODELS,
    createClient(env: DriverEnv): ProviderClient {
      const baseUrl = env.provider.baseUrl.replace(/\/+$/, '')
      const label = env.provider.label
      const secretsForErrors: readonly string[] = [env.secrets.apiKey, env.secrets.secretKey ?? '']

      /**
       * Sign a FRESH token for this one request.
       *
       * Called per request and per poll probe on purpose: the JWT lives 30
       * minutes, and a queued Sora/Kling render can easily be polled longer than
       * that. Caching the header would turn a slow task into a 401.
       */
      const signHeaders = (): Record<string, string> => {
        try {
          return {
            ...env.provider.headers,
            ...authHeaders(env.provider, env.secrets, KLING_AUTH),
          }
        } catch (error) {
          const detail = error instanceof Error ? error.message : String(error)
          throw new StudioError('unauthorized', `${label} 的 JWT 认证配置不完整：${detail}`)
        }
      }

      /**
       * Parse `{code, message, data}`.
       *
       * HTTP 200 with a business error is common (wrong parameter, expired task),
       * so the envelope — not the status code — decides success.
       */
      const unwrapEnvelope = (text: string): Envelope => {
        const root = parseJson<Record<string, unknown>>(text, label)
        const code = root['code']
        const failed = code !== undefined && code !== null && code !== 0 && code !== '0'
        if (failed) {
          const message = typeof root['message'] === 'string' && root['message'].trim() !== '' ? root['message'].trim() : '未知错误'
          throw new StudioError('upstream-failed', `${label} 返回错误（code ${String(code)}）：${message}`)
        }
        return { root, data: isRecord(root['data']) ? root['data'] : {} }
      }

      /** Read the task id, tolerating both `data.task_id` and a top-level one. */
      const readTaskId = (envelope: Envelope): string | undefined => {
        for (const candidate of [envelope.data['task_id'], envelope.root['task_id']]) {
          if (typeof candidate === 'string' && candidate.trim() !== '') return candidate.trim()
        }
        return undefined
      }

      /** Poll one image task and return its downloaded result URL. */
      const pollImage = async (taskId: string): Promise<string> => {
        let resultUrl: string | undefined
        await pollUntilDone(env, {
          label: `${label} 图像任务`,
          intervalMs: env.pollIntervalMs,
          timeoutMs: env.provider.timeoutMs,
          probe: async () => {
            const { text } = await requestText(env, {
              method: 'GET',
              url: `${baseUrl}/v1/images/generations/${encodeURIComponent(taskId)}`,
              headers: { accept: 'application/json', ...signHeaders() },
              timeoutMs: env.imageTimeoutMs,
              secrets: secretsForErrors,
            })
            const { data } = unwrapEnvelope(text)
            const status = taskStatusOf(data)
            if (status === 'failed') {
              const detail = failureDetailOf(data)
              return {
                status,
                done: false,
                failed: new StudioError('upstream-failed', `${label} 图像生成失败${detail === '' ? '。' : `：${detail}`}`),
              }
            }
            if (status !== 'succeed') return { status, done: false }
            const url = firstResultUrlOf(data, 'images')
            if (url === undefined) {
              return {
                status,
                done: false,
                failed: new StudioError('upstream-failed', `${label} 图像任务成功但没有返回图片地址。`),
              }
            }
            resultUrl = url
            return { status, done: true }
          },
        })
        const url = resultUrl
        if (url === undefined) {
          throw new StudioError('upstream-failed', `${label} 图像任务完成但没有拿到结果地址。`)
        }
        return url
      }

      return {
        async generateImage(request: ImageRequest): Promise<ImageOutcome> {
          const negativePrompt = negativePromptOf(env.extra)
          const body: Record<string, unknown> = {
            model_name: request.model,
            prompt: request.prompt,
            aspect_ratio: request.ratio,
            resolution: request.size,
            n: 1,
            ...(negativePrompt === '' ? {} : { negative_prompt: negativePrompt }),
            ...extraFields(env.extra),
          }
          const { text } = await requestText(env, {
            method: 'POST',
            url: `${baseUrl}/v1/images/generations`,
            headers: { accept: 'application/json', ...signHeaders() },
            body,
            timeoutMs: env.imageTimeoutMs,
            secrets: secretsForErrors,
          })
          const taskId = readTaskId(unwrapEnvelope(text))
          if (taskId === undefined) {
            throw new StudioError('upstream-failed', `${label} 没有返回图像任务 id（响应中没有 data.task_id）。`)
          }
          const url = await pollImage(taskId)
          const bytes = await env.download(url, {
            timeoutMs: env.videoTimeoutMs,
            ...(env.signal === undefined ? {} : { signal: env.signal }),
          })
          const media = assertMedia(bytes, 'image', label)
          return { bytes: media.bytes, mediaType: media.mediaType, upstreamId: taskId }
        },

        async generateVideo(request: VideoRequest): Promise<VideoOutcome> {
          // Kling's image2video takes one image (`image`). A last frame would need
          // `image_tail`, which is not wired here: refuse instead of dropping it.
          if (request.lastFrame !== undefined) {
            throw new StudioError('invalid-parameter', `${label} 的视频驱动暂不支持尾帧（image_tail）；请只传首帧。`)
          }
          const nonImage = request.references.find((reference: MediaReference) => reference.kind !== 'image')
          if (nonImage !== undefined) {
            throw new StudioError('invalid-parameter', `${label} 的视频驱动只接受图片参考，不接受音频或视频。`)
          }
          const referenceImage = request.references.find((reference: MediaReference) => reference.kind === 'image')
          if (referenceImage !== undefined && (referenceImage.url === undefined || referenceImage.url === '')) {
            throw new StudioError('invalid-reference', `${label} 的参考图还没有被解析成地址，无法发送请求。`)
          }
          const imageUrl = request.firstFrame ?? referenceImage?.url
          const kind = imageUrl === undefined ? 'text2video' : 'image2video'
          const modeParam = env.provider.params['mode']
          const mode = typeof modeParam === 'string' && modeParam.trim() !== '' ? modeParam.trim() : 'pro'
          const negativePrompt = negativePromptOf(env.extra)
          const body: Record<string, unknown> = {
            model_name: request.model,
            prompt: request.prompt,
            aspect_ratio: request.ratio,
            duration: String(request.seconds ?? 5),
            mode,
            ...(imageUrl === undefined ? {} : { image: imageUrl }),
            ...(negativePrompt === '' ? {} : { negative_prompt: negativePrompt }),
            ...extraFields(env.extra),
          }
          const { text } = await requestText(env, {
            method: 'POST',
            url: `${baseUrl}/v1/videos/${kind}`,
            headers: { accept: 'application/json', ...signHeaders() },
            body,
            timeoutMs: env.videoTimeoutMs,
            secrets: secretsForErrors,
          })
          const created = unwrapEnvelope(text)
          const taskId = readTaskId(created)
          if (taskId === undefined) {
            throw new StudioError('upstream-failed', `${label} 没有返回视频任务 id（响应中没有 data.task_id）。`)
          }
          const taskUrl = `${baseUrl}/v1/videos/${kind}/${encodeURIComponent(taskId)}`
          let resultUrl: string | undefined
          await pollUntilDone(env, {
            label: `${label} 视频任务`,
            intervalMs: env.pollIntervalMs,
            timeoutMs: env.provider.timeoutMs,
            probe: async () => {
              // A brand-new token every probe: see `signHeaders` above.
              const { text: statusText } = await requestText(env, {
                method: 'GET',
                url: taskUrl,
                headers: { accept: 'application/json', ...signHeaders() },
                timeoutMs: env.videoTimeoutMs,
                secrets: secretsForErrors,
              })
              const { data } = unwrapEnvelope(statusText)
              const status = taskStatusOf(data)
              if (status === 'failed') {
                const detail = failureDetailOf(data)
                return {
                  status,
                  done: false,
                  failed: new StudioError('upstream-failed', `${label} 视频生成失败${detail === '' ? '。' : `：${detail}`}`),
                }
              }
              if (status !== 'succeed') return { status, done: false }
              const url = firstResultUrlOf(data, 'videos')
              if (url === undefined) {
                return {
                  status,
                  done: false,
                  failed: new StudioError('upstream-failed', `${label} 视频任务成功但没有返回视频地址。`),
                }
              }
              resultUrl = url
              return { status, done: true }
            },
          })
          const url = resultUrl
          if (url === undefined) {
            throw new StudioError('upstream-failed', `${label} 视频任务完成但没有拿到结果地址。`)
          }
          const bytes = await env.download(url, {
            timeoutMs: env.videoTimeoutMs,
            ...(env.signal === undefined ? {} : { signal: env.signal }),
          })
          const media = assertMedia(bytes, 'video', label)
          return { bytes: media.bytes, mediaType: media.mediaType, upstreamId: taskId }
        },

        async probe(): Promise<{ ok: boolean; message: string }> {
          // Kling has no public, side-effect-free endpoint to call. Signing a token
          // locally is the cheap check: it proves both secrets resolved and are
          // usable, without spending a generation request.
          if (env.secrets.apiKey.trim() === '') {
            return { ok: false, message: `${label} 还没有配置 Access Key。` }
          }
          try {
            signHeaders()
            return { ok: true, message: '已配置（无公开探测端点）' }
          } catch (error) {
            return { ok: false, message: error instanceof Error ? error.message : String(error) }
          }
        },
      }
    },
  }
}
