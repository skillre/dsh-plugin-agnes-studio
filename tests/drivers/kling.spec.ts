/**
 * Offline tests for the Kling (可灵) driver.
 *
 * The two things worth pinning down here: a well-formed HS256 JWT on every hop
 * (including each poll), and the `{code, message, data}` envelope where HTTP 200
 * can still mean failure. No test touches the network.
 */

import { createHmac } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { StudioError } from '../../src/errors.js'
import { createKlingDriver } from '../../src/providers/drivers/kling.js'
import type { DriverEnv, DriverSecrets, FetchLike, ResolvedProvider } from '../../src/providers/types.js'
import type { ImageRequest, ProviderConfig, VideoRequest } from '../../src/types.js'

const BASE = 'https://api.klingai.com'

/** A 1x1 transparent PNG. */
const PNG_BYTES = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00,
  0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89,
])

/** A minimal MP4 (`ftyp` at byte 4). */
const MP4_BYTES = new Uint8Array([
  0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0x00, 0x00, 0x02, 0x00,
])

interface RecordedCall {
  readonly url: string
  readonly method: string
  readonly headers: Readonly<Record<string, string>>
  readonly body: unknown
}

function headerObject(headers: RequestInit['headers']): Record<string, string> {
  const result: Record<string, string> = {}
  if (headers === undefined) return result
  new Headers(headers).forEach((value, key) => {
    result[key.toLowerCase()] = value
  })
  return result
}

function scriptedFetch(
  handler: (url: string, method: string, body: unknown) => Response | Promise<Response>,
): { fetchImpl: FetchLike; calls: RecordedCall[] } {
  const calls: RecordedCall[] = []
  const fetchImpl: FetchLike = async (url, init) => {
    const method = init?.method ?? 'GET'
    const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined
    calls.push({ url, method, headers: headerObject(init?.headers), body })
    return handler(url, method, body)
  }
  return { fetchImpl, calls }
}

function decodeJsonSegment(segment: string): Record<string, unknown> {
  return JSON.parse(Buffer.from(segment, 'base64url').toString('utf8')) as Record<string, unknown>
}

/** Assert `Authorization: Bearer <three-part JWS>` and return its segments. */
function jwtFrom(headers: Readonly<Record<string, string>>): string[] {
  const value = headers['authorization']
  expect(value).toBeDefined()
  const match = /^Bearer (.+)$/.exec(value ?? '')
  expect(match).not.toBeNull()
  const parts = (match?.[1] ?? '').split('.')
  expect(parts).toHaveLength(3)
  return parts
}

/** Assert the JWT is a valid HS256 token signed with the test Secret Key. */
function expectValidJwt(headers: Readonly<Record<string, string>>): void {
  const parts = jwtFrom(headers)
  expect(decodeJsonSegment(parts[0] ?? '')).toEqual({ alg: 'HS256', typ: 'JWT' })
  const payload = decodeJsonSegment(parts[1] ?? '')
  expect(payload['iss']).toBe('ak-test')
  const exp = payload['exp']
  const nbf = payload['nbf']
  expect(typeof exp).toBe('number')
  expect(typeof nbf).toBe('number')
  expect((exp as number) - (nbf as number)).toBe(1805)
  const expected = createHmac('sha256', 'sk-test').update(`${parts[0]}.${parts[1]}`).digest('base64url')
  expect(parts[2]).toBe(expected)
}

function providerOf(patch: Partial<ResolvedProvider> = {}): ResolvedProvider {
  const raw: ProviderConfig = {
    id: 'kling-main',
    label: '可灵',
    driver: 'kling',
    baseUrl: BASE,
    enabled: true,
    apiKeyEnv: 'KLING_ACCESS_KEY',
    secretKeyEnv: 'KLING_SECRET_KEY',
    authType: 'auto',
    headerName: 'Authorization',
    headerPrefix: '',
    queryParam: 'key',
    allowPrivate: false,
    headers: '',
    params: '',
    timeoutMs: 0,
    models: [],
  }
  return {
    id: 'kling-main',
    label: '可灵',
    driver: 'kling',
    baseUrl: BASE,
    enabled: true,
    apiKeyEnv: 'KLING_ACCESS_KEY',
    secretKeyEnv: 'KLING_SECRET_KEY',
    authType: 'auto',
    headerName: 'Authorization',
    headerPrefix: '',
    queryParam: 'key',
    allowPrivate: false,
    headers: {},
    params: {},
    timeoutMs: 60_000,
    models: [],
    raw,
    ...patch,
  }
}

function makeEnv(options: {
  readonly fetchImpl: FetchLike
  readonly extra?: Readonly<Record<string, unknown>>
  readonly download?: DriverEnv['download']
  readonly secrets?: DriverSecrets
  readonly provider?: Partial<ResolvedProvider>
  readonly sleep?: DriverEnv['sleep']
}): DriverEnv {
  return {
    provider: providerOf(options.provider ?? {}),
    secrets: options.secrets ?? { apiKey: 'ak-test', secretKey: 'sk-test' },
    fetchImpl: options.fetchImpl,
    sleep: options.sleep ?? (async () => {}),
    imageTimeoutMs: 5_000,
    videoTimeoutMs: 5_000,
    pollIntervalMs: 1,
    maxMediaBytes: 1_000_000,
    log: () => {},
    download: options.download ?? (async () => PNG_BYTES),
    extra: options.extra ?? {},
  }
}

function imageRequest(patch: Partial<ImageRequest> = {}): ImageRequest {
  return { kind: 'image', prompt: 'a cat', model: 'kling-v2-1', size: '1k', ratio: '1:1', references: [], ...patch }
}

function videoRequest(patch: Partial<VideoRequest> = {}): VideoRequest {
  return {
    kind: 'video',
    prompt: 'a cat surfing',
    model: 'kling-v2-1',
    mode: 'text',
    size: '1k',
    ratio: '16:9',
    seconds: 5,
    references: [],
    ...patch,
  }
}

async function studioErrorOf(promise: Promise<unknown>): Promise<StudioError> {
  try {
    await promise
  } catch (error) {
    expect(error).toBeInstanceOf(StudioError)
    return error as StudioError
  }
  throw new Error('expected the call to reject with a StudioError')
}

describe('kling driver metadata', () => {
  it('declares id, label, kinds, JWT auth, base URL and timeout', () => {
    const driver = createKlingDriver()
    expect(driver.id).toBe('kling')
    expect(driver.label).toBe('可灵')
    expect([...driver.kinds]).toEqual(['image', 'video'])
    expect(driver.auth).toEqual({
      defaultKind: 'jwt-hmac',
      supported: ['jwt-hmac', 'bearer', 'header'],
      secretRoles: ['apiKey', 'secretKey'],
    })
    expect(driver.defaultBaseUrl).toBe(BASE)
    expect(driver.defaultTimeoutMs).toBe(900_000)
  })

  it('ships the Kling image and video defaults', () => {
    const models = createKlingDriver().defaultModels
    const image = models.find((model) => model.kind === 'image')
    expect(image?.id).toBe('kling-v2-1')
    expect(image?.label).toBe('可灵图像 2.1')
    expect(image?.sizes).toEqual(['1k', '2k'])
    expect(image?.ratios).toEqual(['16:9', '9:16', '1:1', '4:3', '3:4', '3:2', '2:3'])
    expect(image?.maxImages).toBe(2)

    const video = models.find((model) => model.kind === 'video')
    expect(video?.id).toBe('kling-v2-1')
    expect(video?.label).toBe('可灵视频 2.1')
    expect(video?.sizes).toEqual(['1k', '2k'])
    expect(video?.modes).toEqual(['text', 'image'])
    expect(video?.seconds).toEqual([5, 10])
    expect(video?.maxImages).toBe(1)
  })
})

describe('kling image generation', () => {
  it('posts model_name/aspect_ratio/resolution with a signed JWT, polls and downloads', async () => {
    const { fetchImpl, calls } = scriptedFetch((url, method) => {
      if (method === 'POST' && url === `${BASE}/v1/images/generations`) {
        return Response.json({ code: 0, message: 'SUCCEED', data: { task_id: 'img-task-1', task_status: 'submitted' } })
      }
      if (method === 'GET' && url === `${BASE}/v1/images/generations/img-task-1`) {
        return Response.json({
          code: 0,
          message: 'SUCCEED',
          data: {
            task_id: 'img-task-1',
            task_status: 'succeed',
            task_result: { images: [{ url: 'https://cdn.klingai.com/out.png' }] },
          },
        })
      }
      throw new Error(`unexpected request: ${method} ${url}`)
    })
    let downloadedUrl = ''
    const download: DriverEnv['download'] = async (url) => {
      downloadedUrl = url
      return PNG_BYTES
    }
    const env = makeEnv({ fetchImpl, download, extra: { negative_prompt: 'blurry' } })
    const outcome = await createKlingDriver().createClient(env).generateImage(imageRequest())

    expect(outcome.upstreamId).toBe('img-task-1')
    expect(outcome.mediaType).toBe('image/png')
    expect(Array.from(outcome.bytes)).toEqual(Array.from(PNG_BYTES))
    expect(downloadedUrl).toBe('https://cdn.klingai.com/out.png')

    expect(calls).toHaveLength(2)
    expect(calls[0]?.url).toBe(`${BASE}/v1/images/generations`)
    expect(calls[0]?.method).toBe('POST')
    expect(calls[0]?.body).toEqual({
      model_name: 'kling-v2-1',
      prompt: 'a cat',
      aspect_ratio: '1:1',
      resolution: '1k',
      n: 1,
      negative_prompt: 'blurry',
    })
    expect(calls[1]?.url).toBe(`${BASE}/v1/images/generations/img-task-1`)
    expect(calls[1]?.method).toBe('GET')
    // Submit AND poll each carry a valid Bearer <three-part JWS>.
    expectValidJwt(calls[0]?.headers ?? {})
    expectValidJwt(calls[1]?.headers ?? {})
  })

  it('re-signs a fresh JWT for the poll instead of reusing the submit token', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const start = Date.parse('2026-12-07T00:00:00Z')
    vi.setSystemTime(start)
    try {
      const { fetchImpl, calls } = scriptedFetch((url, method) => {
        if (method === 'POST') {
          return Response.json({ code: 0, data: { task_id: 'img-task-2' } })
        }
        return Response.json({
          code: 0,
          data: {
            task_id: 'img-task-2',
            task_status: 'succeed',
            task_result: { images: [{ url: 'https://cdn.klingai.com/out.png' }] },
          },
        })
      })
      // Six minutes pass before the poll: a cached submit token would still be
      // valid, but the driver must mint a new one for the poll.
      const sleep: DriverEnv['sleep'] = async () => {
        vi.setSystemTime(start + 6 * 60_000)
      }
      await createKlingDriver()
        .createClient(makeEnv({ fetchImpl, sleep }))
        .generateImage(imageRequest())

      expect(calls).toHaveLength(2)
      const firstToken = jwtFrom(calls[0]?.headers ?? {}).join('.')
      const secondToken = jwtFrom(calls[1]?.headers ?? {}).join('.')
      expect(secondToken).not.toBe(firstToken)
      expectValidJwt(calls[0]?.headers ?? {})
      expectValidJwt(calls[1]?.headers ?? {})
    } finally {
      vi.useRealTimers()
    }
  })

  it('treats HTTP 200 with code !== 0 on the poll as a failure', async () => {
    const { fetchImpl } = scriptedFetch((url, method) => {
      if (method === 'POST') return Response.json({ code: 0, data: { task_id: 'img-task-3' } })
      return Response.json({ code: 1201, message: 'task not found', data: null })
    })
    const env = makeEnv({ fetchImpl })
    const error = await studioErrorOf(createKlingDriver().createClient(env).generateImage(imageRequest()))
    expect(error.code).toBe('upstream-failed')
    expect(error.message).toContain('可灵')
    expect(error.message).toContain('task not found')
  })

  it('surfaces a terminal task_status: failed message', async () => {
    const { fetchImpl } = scriptedFetch((url, method) => {
      if (method === 'POST') return Response.json({ code: 0, data: { task_id: 'img-task-4' } })
      return Response.json({ code: 0, data: { task_status: 'failed', task_status_msg: 'content moderation' } })
    })
    const env = makeEnv({ fetchImpl })
    const error = await studioErrorOf(createKlingDriver().createClient(env).generateImage(imageRequest()))
    expect(error.code).toBe('upstream-failed')
    expect(error.message).toContain('可灵')
    expect(error.message).toContain('content moderation')
  })

  it('treats HTTP 200 with code !== 0 on submit as a failure before any poll', async () => {
    const { fetchImpl, calls } = scriptedFetch(() => Response.json({ code: 1002, message: 'bad param', data: null }))
    const env = makeEnv({ fetchImpl })
    const error = await studioErrorOf(createKlingDriver().createClient(env).generateImage(imageRequest()))
    expect(error.code).toBe('upstream-failed')
    expect(error.message).toContain('bad param')
    expect(calls).toHaveLength(1)
  })

  it('never lets model extra override model_name/prompt', async () => {
    const { fetchImpl, calls } = scriptedFetch((url, method) => {
      if (method === 'POST') {
        return Response.json({ code: 0, data: { task_id: 'img-task-5' } })
      }
      return Response.json({
        code: 0,
        data: {
          task_status: 'succeed',
          task_result: { images: [{ url: 'https://cdn.klingai.com/out.png' }] },
        },
      })
    })
    const env = makeEnv({ fetchImpl, extra: { model_name: 'evil-model', prompt: 'evil prompt', watermark: true } })
    await createKlingDriver().createClient(env).generateImage(imageRequest())
    const body = calls[0]?.body as Record<string, unknown>
    expect(body['model_name']).toBe('kling-v2-1')
    expect(body['prompt']).toBe('a cat')
    expect(body['watermark']).toBe(true)
  })
})

describe('kling video generation', () => {
  it('submits to text2video with duration/mode strings and downloads the result', async () => {
    const { fetchImpl, calls } = scriptedFetch((url, method) => {
      if (method === 'POST' && url === `${BASE}/v1/videos/text2video`) {
        return Response.json({ code: 0, data: { task_id: 'video-task-1', task_status: 'submitted' } })
      }
      if (method === 'GET' && url === `${BASE}/v1/videos/text2video/video-task-1`) {
        return Response.json({
          code: 0,
          data: {
            task_id: 'video-task-1',
            task_status: 'succeed',
            task_result: { videos: [{ url: 'https://cdn.klingai.com/out.mp4' }] },
          },
        })
      }
      throw new Error(`unexpected request: ${method} ${url}`)
    })
    let downloadedUrl = ''
    const download: DriverEnv['download'] = async (url) => {
      downloadedUrl = url
      return MP4_BYTES
    }
    const env = makeEnv({ fetchImpl, download })
    const outcome = await createKlingDriver().createClient(env).generateVideo(videoRequest())

    expect(outcome.upstreamId).toBe('video-task-1')
    expect(outcome.mediaType).toBe('video/mp4')
    expect(Array.from(outcome.bytes)).toEqual(Array.from(MP4_BYTES))
    expect(downloadedUrl).toBe('https://cdn.klingai.com/out.mp4')
    expect(calls[0]?.body).toEqual({
      model_name: 'kling-v2-1',
      prompt: 'a cat surfing',
      aspect_ratio: '16:9',
      duration: '5',
      mode: 'pro',
    })
    expect(calls[0]?.body).not.toHaveProperty('image')
    expectValidJwt(calls[0]?.headers ?? {})
    expectValidJwt(calls[1]?.headers ?? {})
  })

  it('chooses image2video and sends the first frame when firstFrame is set', async () => {
    const { fetchImpl, calls } = scriptedFetch((url, method) => {
      if (method === 'POST' && url === `${BASE}/v1/videos/image2video`) {
        return Response.json({ code: 0, data: { task_id: 'video-task-2' } })
      }
      if (method === 'GET' && url === `${BASE}/v1/videos/image2video/video-task-2`) {
        return Response.json({
          code: 0,
          data: { task_status: 'succeed', task_result: { videos: [{ url: 'https://cdn.klingai.com/out.mp4' }] } },
        })
      }
      throw new Error(`unexpected request: ${method} ${url}`)
    })
    const env = makeEnv({ fetchImpl, download: async () => MP4_BYTES })
    const outcome = await createKlingDriver()
      .createClient(env)
      .generateVideo(videoRequest({ mode: 'image', firstFrame: 'https://refs.example.com/first.png' }))

    expect(outcome.mediaType).toBe('video/mp4')
    expect(calls[0]?.url).toBe(`${BASE}/v1/videos/image2video`)
    expect((calls[0]?.body as Record<string, unknown>)['image']).toBe('https://refs.example.com/first.png')
  })

  it('uses an image reference for i2v and honours params.mode', async () => {
    const { fetchImpl, calls } = scriptedFetch((url, method) => {
      if (method === 'POST') return Response.json({ code: 0, data: { task_id: 'video-task-3' } })
      return Response.json({
        code: 0,
        data: { task_status: 'succeed', task_result: { videos: [{ url: 'https://cdn.klingai.com/out.mp4' }] } },
      })
    })
    const env = makeEnv({
      fetchImpl,
      download: async () => MP4_BYTES,
      provider: { params: { mode: 'std' } },
    })
    await createKlingDriver()
      .createClient(env)
      .generateVideo(videoRequest({ mode: 'image', references: [{ kind: 'image', url: 'https://refs.example.com/a.png' }] }))

    expect(calls[0]?.url).toBe(`${BASE}/v1/videos/image2video`)
    expect(calls[0]?.body).toMatchObject({
      image: 'https://refs.example.com/a.png',
      mode: 'std',
    })
  })

  it('refuses an unsupported last frame instead of silently dropping it', async () => {
    const fetchImpl = vi.fn(async () => new Response('{}'))
    const env = makeEnv({ fetchImpl })
    const error = await studioErrorOf(
      createKlingDriver()
        .createClient(env)
        .generateVideo(videoRequest({ mode: 'keyframe', firstFrame: 'https://refs.example.com/a.png', lastFrame: 'https://refs.example.com/b.png' })),
    )
    expect(error.code).toBe('invalid-parameter')
    expect(error.message).toContain('可灵')
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('reports a task_status: failed video with its detail', async () => {
    const { fetchImpl } = scriptedFetch((url, method) => {
      if (method === 'POST') return Response.json({ code: 0, data: { task_id: 'video-task-bad' } })
      return Response.json({ code: 0, data: { task_status: 'failed', task_status_msg: 'image url invalid' } })
    })
    const env = makeEnv({ fetchImpl })
    const error = await studioErrorOf(createKlingDriver().createClient(env).generateVideo(videoRequest()))
    expect(error.code).toBe('upstream-failed')
    expect(error.message).toContain('可灵')
    expect(error.message).toContain('image url invalid')
  })
})

describe('kling auth and probe', () => {
  it('fails with an unauthorized StudioError when the Secret Key is missing', async () => {
    const env = makeEnv({ fetchImpl: vi.fn(async () => new Response('{}')), secrets: { apiKey: 'ak-test' } })
    const error = await studioErrorOf(createKlingDriver().createClient(env).generateImage(imageRequest()))
    expect(error.code).toBe('unauthorized')
    expect(error.message).toContain('可灵')
    expect(error.message).toContain('Secret Key')
  })

  it('probes ok when both secrets can sign a JWT, without any network call', async () => {
    const fetchImpl = vi.fn(async () => new Response('{}'))
    const env = makeEnv({ fetchImpl })
    const result = await createKlingDriver().createClient(env).probe?.()
    expect(result).toEqual({ ok: true, message: '已配置（无公开探测端点）' })
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('probes not ok when the Secret Key is missing', async () => {
    const env = makeEnv({ fetchImpl: vi.fn(async () => new Response('{}')), secrets: { apiKey: 'ak-test' } })
    const result = await createKlingDriver().createClient(env).probe?.()
    expect(result?.ok).toBe(false)
    expect(result?.message).toContain('可灵')
    expect(result?.message).toContain('Secret Key')
  })

  it('probes not ok when the Access Key is empty', async () => {
    const env = makeEnv({
      fetchImpl: vi.fn(async () => new Response('{}')),
      secrets: { apiKey: '', secretKey: 'sk-test' },
    })
    const result = await createKlingDriver().createClient(env).probe?.()
    expect(result?.ok).toBe(false)
    expect(result?.message).toContain('Access Key')
  })
})
