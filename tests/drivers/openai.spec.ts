/**
 * Offline tests for the OpenAI driver.
 *
 * The driver owns the protocol, so these assert the exact wire contract: URL,
 * method, Authorization header, JSON body, the poll cadence and the
 * authenticated `/content` download. Every test is hermetic — a scripted fetch
 * stands in for api.openai.com and `sleep` resolves immediately.
 */

import { describe, expect, it, vi } from 'vitest'
import { StudioError } from '../../src/errors.js'
import { createOpenaiDriver } from '../../src/providers/drivers/openai.js'
import type { DriverEnv, DriverSecrets, FetchLike, ResolvedProvider } from '../../src/providers/types.js'
import type { ImageRequest, ProviderConfig, VideoRequest } from '../../src/types.js'

/** A 1x1 transparent PNG — the smallest valid image format. */
const PNG_BYTES = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00,
  0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89,
])

/** A minimal MP4 (`ftyp` at byte 4 is what the media sniffer looks for). */
const MP4_BYTES = new Uint8Array([
  0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0x00, 0x00, 0x02, 0x00,
])

/** One request the fake upstream saw. */
interface RecordedCall {
  readonly url: string
  readonly method: string
  readonly headers: Readonly<Record<string, string>>
  readonly body: unknown
}

/** Lower-case every recorded header so assertions do not depend on casing. */
function headerObject(headers: RequestInit['headers']): Record<string, string> {
  const result: Record<string, string> = {}
  if (headers === undefined) return result
  new Headers(headers).forEach((value, key) => {
    result[key.toLowerCase()] = value
  })
  return result
}

/** A scripted fetch that records every call; the handler builds the response. */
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

/** Build a resolved provider with the OpenAI defaults. */
function providerOf(patch: Partial<ResolvedProvider> = {}): ResolvedProvider {
  const raw: ProviderConfig = {
    id: 'openai-main',
    label: 'OpenAI',
    driver: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    enabled: true,
    apiKeyEnv: 'OPENAI_API_KEY',
    secretKeyEnv: '',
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
    id: 'openai-main',
    label: 'OpenAI',
    driver: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    enabled: true,
    apiKeyEnv: 'OPENAI_API_KEY',
    secretKeyEnv: '',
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

/** Build a fully fake DriverEnv. */
function makeEnv(options: {
  readonly fetchImpl: FetchLike
  readonly extra?: Readonly<Record<string, unknown>>
  readonly download?: DriverEnv['download']
  readonly secrets?: DriverSecrets
  readonly provider?: Partial<ResolvedProvider>
}): DriverEnv {
  return {
    provider: providerOf(options.provider ?? {}),
    secrets: options.secrets ?? { apiKey: 'sk-test' },
    fetchImpl: options.fetchImpl,
    sleep: async () => {},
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
  return { kind: 'image', prompt: 'a cat', model: 'gpt-image-2', size: '1024x1024', ratio: '1:1', references: [], ...patch }
}

function videoRequest(patch: Partial<VideoRequest> = {}): VideoRequest {
  return {
    kind: 'video',
    prompt: 'a cat surfing',
    model: 'sora-2',
    mode: 'text',
    size: '1280x720',
    ratio: '16:9',
    seconds: 8,
    references: [],
    ...patch,
  }
}

/** Await a rejection and return it as a StudioError. */
async function studioErrorOf(promise: Promise<unknown>): Promise<StudioError> {
  try {
    await promise
  } catch (error) {
    expect(error).toBeInstanceOf(StudioError)
    return error as StudioError
  }
  throw new Error('expected the call to reject with a StudioError')
}

describe('openai driver metadata', () => {
  it('declares id, label, kinds, auth, base URL and timeout', () => {
    const driver = createOpenaiDriver()
    expect(driver.id).toBe('openai')
    expect(driver.label).toBe('OpenAI')
    expect([...driver.kinds]).toEqual(['image', 'video'])
    expect(driver.auth).toEqual({ defaultKind: 'bearer', supported: ['bearer', 'header'], secretRoles: ['apiKey'] })
    expect(driver.defaultBaseUrl).toBe('https://api.openai.com/v1')
    expect(driver.defaultTimeoutMs).toBe(900_000)
  })

  it('ships the GPT Image 2 and Sora 2 defaults', () => {
    const models = createOpenaiDriver().defaultModels
    const image = models.find((model) => model.kind === 'image')
    expect(image?.id).toBe('gpt-image-2')
    expect(image?.label).toBe('GPT Image 2')
    expect(image?.sizes).toEqual(['1024x1024', '1536x1024', '1024x1536'])
    expect(image?.ratios).toEqual(['1:1', '3:2', '2:3'])
    expect(image?.maxImages).toBe(4)

    const video = models.find((model) => model.kind === 'video')
    expect(video?.id).toBe('sora-2')
    expect(video?.label).toBe('Sora 2')
    expect(video?.sizes).toEqual(['1280x720', '720x1280', '1024x1792', '1792x1024'])
    expect(video?.ratios).toEqual(['16:9', '9:16', '9:16', '16:9'])
    expect(video?.modes).toEqual(['text'])
    expect(video?.seconds).toEqual([4, 8, 12])
    expect(video?.maxImages).toBe(0)
  })
})

describe('openai image generation', () => {
  it('posts the documented body and decodes the base64 result', async () => {
    const { fetchImpl, calls } = scriptedFetch((url) => {
      expect(url).toBe('https://api.openai.com/v1/images/generations')
      return Response.json({ created: 1, data: [{ b64_json: Buffer.from(PNG_BYTES).toString('base64') }] })
    })
    const env = makeEnv({ fetchImpl, extra: { quality: 'high' } })
    const outcome = await createOpenaiDriver().createClient(env).generateImage(imageRequest())

    expect(outcome.mediaType).toBe('image/png')
    expect(Array.from(outcome.bytes)).toEqual(Array.from(PNG_BYTES))
    expect(calls).toHaveLength(1)
    const call = calls[0]
    expect(call?.url).toBe('https://api.openai.com/v1/images/generations')
    expect(call?.method).toBe('POST')
    expect(call?.headers['authorization']).toBe('Bearer sk-test')
    expect(call?.headers['content-type']).toBe('application/json')
    expect(call?.body).toEqual({
      model: 'gpt-image-2',
      prompt: 'a cat',
      size: '1024x1024',
      n: 1,
      quality: 'high',
    })
  })

  it('falls back to downloading data[0].url when no base64 is returned', async () => {
    const { fetchImpl } = scriptedFetch(() =>
      Response.json({ data: [{ url: 'https://cdn.openai.com/generated/out.png' }] }),
    )
    let downloadedUrl = ''
    let downloadTimeout: number | undefined
    const download: DriverEnv['download'] = async (url, options) => {
      downloadedUrl = url
      downloadTimeout = options?.timeoutMs
      return PNG_BYTES
    }
    const env = makeEnv({ fetchImpl, download })
    const outcome = await createOpenaiDriver().createClient(env).generateImage(imageRequest())

    expect(outcome.mediaType).toBe('image/png')
    expect(downloadedUrl).toBe('https://cdn.openai.com/generated/out.png')
    expect(downloadTimeout).toBe(5_000)
  })

  it('never lets model extra override model/prompt', async () => {
    const { fetchImpl, calls } = scriptedFetch(() =>
      Response.json({ data: [{ b64_json: Buffer.from(PNG_BYTES).toString('base64') }] }),
    )
    const env = makeEnv({ fetchImpl, extra: { model: 'evil-image', prompt: 'evil prompt', quality: 'low' } })
    await createOpenaiDriver().createClient(env).generateImage(imageRequest())
    const body = calls[0]?.body as Record<string, unknown>
    expect(body['model']).toBe('gpt-image-2')
    expect(body['prompt']).toBe('a cat')
    expect(body['quality']).toBe('low')
  })

  it('refuses image references instead of silently ignoring them', async () => {
    const fetchImpl = vi.fn(async () => new Response('{}'))
    const env = makeEnv({ fetchImpl })
    const error = await studioErrorOf(
      createOpenaiDriver()
        .createClient(env)
        .generateImage(imageRequest({ references: [{ kind: 'image', url: 'https://refs.example.com/a.png' }] })),
    )
    expect(error.code).toBe('invalid-parameter')
    expect(error.message).toContain('OpenAI')
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('reports a body with neither b64_json nor url instead of storing garbage', async () => {
    const { fetchImpl } = scriptedFetch(() => Response.json({ data: [{}] }))
    const env = makeEnv({ fetchImpl })
    const error = await studioErrorOf(createOpenaiDriver().createClient(env).generateImage(imageRequest()))
    expect(error.code).toBe('upstream-failed')
    expect(error.message).toContain('OpenAI')
  })
})

describe('openai video generation', () => {
  it('submits, polls queued/in_progress to completed, then downloads authenticated content', async () => {
    let polls = 0
    const { fetchImpl, calls } = scriptedFetch((url, method) => {
      if (method === 'POST') {
        expect(url).toBe('https://api.openai.com/v1/videos')
        return Response.json({ id: 'video_123', status: 'queued' })
      }
      if (url === 'https://api.openai.com/v1/videos/video_123/content') {
        return new Response(MP4_BYTES, { status: 200, headers: { 'content-type': 'video/mp4' } })
      }
      if (url === 'https://api.openai.com/v1/videos/video_123') {
        polls += 1
        return Response.json({ id: 'video_123', status: polls === 1 ? 'in_progress' : 'completed' })
      }
      throw new Error(`unexpected request: ${method} ${url}`)
    })
    const env = makeEnv({ fetchImpl })
    const outcome = await createOpenaiDriver().createClient(env).generateVideo(videoRequest())

    expect(outcome.upstreamId).toBe('video_123')
    expect(outcome.mediaType).toBe('video/mp4')
    expect(Array.from(outcome.bytes)).toEqual(Array.from(MP4_BYTES))
    expect(polls).toBe(2)
    expect(calls.map((call) => call.method)).toEqual(['POST', 'GET', 'GET', 'GET'])
    expect(calls[0]?.body).toEqual({
      model: 'sora-2',
      prompt: 'a cat surfing',
      seconds: '8',
      size: '1280x720',
    })
    // Every hop — submit, poll and the binary content route — is authenticated.
    for (const call of calls) expect(call.headers['authorization']).toBe('Bearer sk-test')
  })

  it('surfaces the terminal failure message from error.message', async () => {
    const { fetchImpl } = scriptedFetch((url, method) => {
      if (method === 'POST') return Response.json({ id: 'video_bad', status: 'queued' })
      return Response.json({
        id: 'video_bad',
        status: 'failed',
        error: { code: 'content_policy_violation', message: 'rejected by the safety system' },
      })
    })
    const env = makeEnv({ fetchImpl })
    const error = await studioErrorOf(createOpenaiDriver().createClient(env).generateVideo(videoRequest()))
    expect(error.code).toBe('upstream-failed')
    expect(error.message).toContain('OpenAI')
    expect(error.message).toContain('rejected by the safety system')
  })

  it('refuses a task with no id instead of polling an empty URL', async () => {
    const { fetchImpl } = scriptedFetch(() => Response.json({ status: 'queued' }))
    const env = makeEnv({ fetchImpl })
    const error = await studioErrorOf(createOpenaiDriver().createClient(env).generateVideo(videoRequest()))
    expect(error.code).toBe('upstream-failed')
    expect(error.message).toContain('OpenAI')
  })

  it('refuses i2v references and keyframe modes with a clear parameter error', async () => {
    const fetchImpl = vi.fn(async () => new Response('{}'))
    const client = createOpenaiDriver().createClient(makeEnv({ fetchImpl }))
    const withReferences = await studioErrorOf(
      client.generateVideo(videoRequest({ mode: 'image', references: [{ kind: 'image', url: 'https://refs.example.com/a.png' }] })),
    )
    expect(withReferences.code).toBe('invalid-parameter')
    expect(withReferences.message).toContain('OpenAI')

    const withFrame = await studioErrorOf(
      client.generateVideo(videoRequest({ mode: 'keyframe', firstFrame: 'https://refs.example.com/f.png' })),
    )
    expect(withFrame.code).toBe('invalid-parameter')
    expect(fetchImpl).not.toHaveBeenCalled()
  })
})

describe('openai model listing and probe', () => {
  it('lists model ids from GET /models', async () => {
    const { fetchImpl, calls } = scriptedFetch((url) => {
      expect(url).toBe('https://api.openai.com/v1/models')
      return Response.json({ object: 'list', data: [{ id: 'gpt-image-2' }, { id: 'sora-2' }, { nope: true }] })
    })
    const env = makeEnv({ fetchImpl })
    const result = await createOpenaiDriver().createClient(env).listModels?.()
    expect(result).toEqual({ models: ['gpt-image-2', 'sora-2'] })
    expect(calls[0]?.method).toBe('GET')
    expect(calls[0]?.headers['authorization']).toBe('Bearer sk-test')
  })

  it('never throws from listModels when the endpoint fails', async () => {
    const { fetchImpl } = scriptedFetch(() => new Response('{"error":{"message":"boom"}}', { status: 500 }))
    const env = makeEnv({ fetchImpl })
    const result = await createOpenaiDriver().createClient(env).listModels?.()
    expect(result?.models).toEqual([])
    expect(result?.error).toContain('OpenAI')
  })

  it('reports probe ok when listModels answers and error when it does not', async () => {
    const okEnv = makeEnv({
      fetchImpl: scriptedFetch(() => Response.json({ data: [{ id: 'gpt-image-2' }] })).fetchImpl,
    })
    const ok = await createOpenaiDriver().createClient(okEnv).probe?.()
    expect(ok?.ok).toBe(true)
    expect(ok?.message).toContain('1')

    const badEnv = makeEnv({
      fetchImpl: scriptedFetch(() => new Response('{"error":{"message":"bad key"}}', { status: 401 })).fetchImpl,
    })
    const bad = await createOpenaiDriver().createClient(badEnv).probe?.()
    expect(bad?.ok).toBe(false)
    expect(bad?.message).toContain('OpenAI')
  })
})
