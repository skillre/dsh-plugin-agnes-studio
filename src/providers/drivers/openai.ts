/**
 * OpenAI driver.
 *
 * Two very different protocols live behind one vendor:
 *
 * - Images are synchronous: one JSON POST returns the picture inline as base64
 *   (GPT image models always do) or as a URL we download.
 * - Videos are asynchronous: submit to `/videos`, poll `/videos/{id}` until
 *   `completed`, then fetch the bytes from `/videos/{id}/content` — that content
 *   route is authenticated, so it must NOT go through the shared unauthenticated
 *   `download` helper.
 *
 * UNVERIFIED (2026-12 API surface): the `gpt-image-2` / `sora-2` model ids and
 * the exact `size` strings are taken from the provider plan (`gpt-image-1` was
 * retired 2026-10). Both are configurable per provider, so a rename only needs a
 * settings edit, never a code change. `ratio` is deliberately unused by the
 * image API: the aspect ratio is baked into the `size` string.
 */

import { decodeBase64 } from '../../agnes.js'
import type { ImageOutcome, VideoOutcome } from '../../agnes.js'
import { StudioError } from '../../errors.js'
import type { DriverAuthInfo, ImageRequest, ProviderModelConfig, VideoRequest } from '../../types.js'
import { authHeaders } from '../auth.js'
import { assertMedia, parseJson, requestBytes, requestText } from '../http.js'
import { pollUntilDone } from '../poll.js'
import type { DriverEnv, MediaDriver, ProviderClient } from '../types.js'

/** Driver id stored in configuration. */
export const OPENAI_DRIVER_ID = 'openai'

/**
 * The fields a model-level `extra` object may never overwrite.
 *
 * `extra` is merged last (so `quality`, `background`, `output_format` … win over
 * defaults), but the request's identity — which model, which prompt, which task —
 * must always come from the validated request, never from an arbitrary JSON blob
 * typed into the settings page.
 */
const RESERVED_FIELDS: readonly string[] = ['model', 'model_name', 'prompt', 'content', 'input', 'task_id']

/** The driver's authentication shape (Bearer is the OpenAI default). */
const OPENAI_AUTH: DriverAuthInfo = {
  defaultKind: 'bearer',
  supported: ['bearer', 'header'],
  secretRoles: ['apiKey'],
}

/** The models pre-filled by the add-provider wizard. */
const DEFAULT_MODELS: readonly ProviderModelConfig[] = [
  {
    id: 'gpt-image-2',
    kind: 'image',
    label: 'GPT Image 2',
    // Sizes are the API's `size` values; ratio is shown for the UI only.
    note: 'OpenAI 图像模型：一次请求返回一张图（base64 或 URL），比例由 size 决定。',
    sizes: ['1024x1024', '1536x1024', '1024x1536'],
    ratios: ['1:1', '3:2', '2:3'],
    modes: [],
    seconds: [],
    maxImages: 4,
    supportsVideoReference: false,
    supportsAudioReference: false,
    extra: '',
  },
  {
    id: 'sora-2',
    kind: 'video',
    label: 'Sora 2',
    // Ratios are aligned with the sizes above (1792x1024 is 16:9, 1024x1792 9:16).
    note: 'Sora 2 异步视频：提交后轮询 /videos/{id}，再从 /content 取回文件。',
    sizes: ['1280x720', '720x1280', '1024x1792', '1792x1024'],
    ratios: ['16:9', '9:16', '9:16', '16:9'],
    modes: ['text'],
    seconds: [4, 8, 12],
    maxImages: 0,
    supportsVideoReference: false,
    supportsAudioReference: false,
    extra: '',
  },
]

/** Copy `extra` without the fields the request itself owns. */
function extraFields(extra: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const result: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(extra)) {
    if (RESERVED_FIELDS.includes(key)) continue
    result[key] = value
  }
  return result
}

/** Pull a human-readable message out of the several error shapes a task carries. */
function describeError(error: unknown): string {
  if (typeof error === 'string') return error.trim().slice(0, 300)
  if (error === null || typeof error !== 'object') return ''
  const record = error as Record<string, unknown>
  for (const candidate of [record['message'], record['code']]) {
    if (typeof candidate === 'string' && candidate.trim() !== '') return candidate.trim().slice(0, 300)
  }
  return ''
}

/** One parsed image entry from `/images/generations`. */
interface ImageResponse {
  readonly data?: unknown
}

/** One parsed video status answer from `/videos/{id}`. */
interface VideoResponse {
  readonly id?: unknown
  readonly status?: unknown
  readonly error?: unknown
}

/** Create the OpenAI driver. */
export function createOpenaiDriver(): MediaDriver {
  return {
    id: OPENAI_DRIVER_ID,
    label: 'OpenAI',
    kinds: ['image', 'video'],
    auth: OPENAI_AUTH,
    defaultBaseUrl: 'https://api.openai.com/v1',
    defaultTimeoutMs: 900_000,
    defaultModels: DEFAULT_MODELS,
    createClient(env: DriverEnv): ProviderClient {
      const baseUrl = env.provider.baseUrl.replace(/\/+$/, '')
      const label = env.provider.label

      /** Auth (re-signed where the scheme needs it) plus any static headers. */
      const authFor = (): Record<string, string> => ({
        ...env.provider.headers,
        ...authHeaders(env.provider, env.secrets, OPENAI_AUTH),
      })

      const listModels = async (): Promise<{ models: readonly string[]; error?: string }> => {
        try {
          const { text } = await requestText(env, {
            method: 'GET',
            url: `${baseUrl}/models`,
            headers: { accept: 'application/json', ...authFor() },
            timeoutMs: env.imageTimeoutMs,
            secrets: [env.secrets.apiKey],
          })
          const parsed = parseJson<{ data?: unknown }>(text, label)
          const entries = Array.isArray(parsed.data) ? parsed.data : []
          const models: string[] = []
          for (const entry of entries) {
            if (entry === null || typeof entry !== 'object') continue
            const id = (entry as Record<string, unknown>)['id']
            if (typeof id === 'string' && id.trim() !== '') models.push(id.trim())
          }
          return { models }
        } catch (error) {
          // `listModels` must NEVER break the Settings page: a dead endpoint is
          // reported as a string next to the field, not as a thrown failure.
          return { models: [], error: error instanceof Error ? error.message : String(error) }
        }
      }

      return {
        async generateImage(request: ImageRequest): Promise<ImageOutcome> {
          // Image-to-image / edits need `/images/edits` with a multipart upload,
          // which this driver does not implement. Refuse explicitly rather than
          // sending a text-only request and silently ignoring the references.
          if (request.references.length > 0) {
            throw new StudioError(
              'invalid-parameter',
              `${label} 的图片驱动暂不支持参考图（图生图/图像编辑需要 multipart 上传）；请去掉参考图后重试。`,
            )
          }
          const size = request.size.trim() === '' ? '1024x1024' : request.size
          const body: Record<string, unknown> = {
            model: request.model,
            prompt: request.prompt,
            size,
            n: 1,
            ...extraFields(env.extra),
          }
          const { text } = await requestText(env, {
            method: 'POST',
            url: `${baseUrl}/images/generations`,
            headers: { accept: 'application/json', ...authFor() },
            body,
            timeoutMs: env.imageTimeoutMs,
            secrets: [env.secrets.apiKey],
          })
          const parsed = parseJson<ImageResponse>(text, label)
          const first = Array.isArray(parsed.data) && parsed.data.length > 0 ? parsed.data[0] : undefined
          if (first === null || typeof first !== 'object') {
            throw new StudioError('upstream-failed', `${label} 没有返回任何图片。`)
          }
          const record = first as Record<string, unknown>
          const b64Json = record['b64_json']
          const b64 = typeof b64Json === 'string' && b64Json.trim() !== '' ? b64Json : undefined
          const urlValue = record['url']
          const url = typeof urlValue === 'string' && urlValue.trim() !== '' ? urlValue.trim() : undefined
          let bytes: Uint8Array
          if (b64 !== undefined) {
            // GPT image models always answer with base64 (`response_format` is
            // fixed), so this is the primary path and a URL is only a fallback.
            bytes = decodeBase64(b64)
          } else if (url !== undefined) {
            bytes = await env.download(url, {
              timeoutMs: env.videoTimeoutMs,
              ...(env.signal === undefined ? {} : { signal: env.signal }),
            })
          } else {
            throw new StudioError('upstream-failed', `${label} 的图片响应里既没有 b64_json 也没有 url。`)
          }
          const media = assertMedia(bytes, 'image', label)
          return { bytes: media.bytes, mediaType: media.mediaType }
        },

        async generateVideo(request: VideoRequest): Promise<VideoOutcome> {
          // Sora's image-to-video needs `input_reference` as an UPLOADED file;
          // this driver is text-only. A silently ignored first frame would
          // produce a plausible but wrong video, so refuse instead.
          const hasMedia =
            request.references.length > 0 || request.firstFrame !== undefined || request.lastFrame !== undefined
          if (request.mode !== 'text' || hasMedia) {
            throw new StudioError(
              'invalid-parameter',
              `${label} 的视频驱动目前只支持纯文本模式（text）：Sora 的图片参考/首尾帧需要先上传文件，本版本尚未实现。`,
            )
          }
          const body: Record<string, unknown> = {
            model: request.model,
            prompt: request.prompt,
            seconds: String(request.seconds ?? 8),
            size: request.size,
            ...extraFields(env.extra),
          }
          const { text } = await requestText(env, {
            method: 'POST',
            url: `${baseUrl}/videos`,
            headers: { accept: 'application/json', ...authFor() },
            body,
            timeoutMs: env.videoTimeoutMs,
            secrets: [env.secrets.apiKey],
          })
          const created = parseJson<VideoResponse>(text, label)
          const idValue = created.id
          if (typeof idValue !== 'string' || idValue.trim() === '') {
            throw new StudioError('upstream-failed', `${label} 没有返回视频任务 id。`)
          }
          const id = idValue.trim()
          const taskUrl = `${baseUrl}/videos/${encodeURIComponent(id)}`
          await pollUntilDone(env, {
            label: `${label} 视频任务`,
            intervalMs: env.pollIntervalMs,
            timeoutMs: env.provider.timeoutMs,
            probe: async () => {
              const { text: statusText } = await requestText(env, {
                method: 'GET',
                url: taskUrl,
                headers: { accept: 'application/json', ...authFor() },
                timeoutMs: env.videoTimeoutMs,
                secrets: [env.secrets.apiKey],
              })
              const status = parseJson<VideoResponse>(statusText, label)
              const state = typeof status.status === 'string' && status.status !== '' ? status.status : 'unknown'
              if (state === 'failed') {
                const detail = describeError(status.error)
                return {
                  status: state,
                  done: false,
                  failed: new StudioError(
                    'upstream-failed',
                    `${label} 视频生成失败${detail === '' ? '。' : `：${detail}`}`,
                  ),
                }
              }
              // `queued` / `in_progress` / anything unknown keeps polling.
              return { status: state, done: state === 'completed' }
            },
          })
          // The bytes route is bearer-authenticated, so it must use the shared
          // bounded-but-authenticated reader instead of `env.download`.
          const bytes = await requestBytes(env, {
            url: `${taskUrl}/content`,
            headers: authFor(),
            timeoutMs: env.videoTimeoutMs,
          })
          const media = assertMedia(bytes, 'video', label)
          return { bytes: media.bytes, mediaType: media.mediaType, upstreamId: id }
        },

        listModels,

        async probe(): Promise<{ ok: boolean; message: string }> {
          const result = await listModels()
          if (result.error === undefined) {
            return { ok: true, message: `连接正常，可用模型 ${result.models.length} 个。` }
          }
          return { ok: false, message: result.error }
        },
      }
    },
  }
}
