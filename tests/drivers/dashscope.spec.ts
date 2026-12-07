/**
 * DashScope driver tests.
 *
 * Hermetic: a fake `fetchImpl` answers canned JSON, a fake `sleep` resolves
 * instantly, and `env.download` hands back pre-baked PNG/MP4 bytes. Nothing here
 * touches the network or a real timer.
 */

import { describe, expect, it } from 'vitest'

import { StudioError } from '../../src/errors.js'
import type { DriverEnv, FetchLike, ResolvedProvider } from '../../src/providers/types.js'
import type { ProviderConfig, ImageRequest, VideoRequest } from '../../src/types.js'
import { createDashscopeDriver } from '../../src/providers/drivers/dashscope.js'

// ── Fixtures ───────────────────────────────────────────────────────────────

/** Minimal valid PNG header (enough for `sniffMediaType`). */
const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00])
/** Fake ISO-BMFF/MP4 header: `ftyp` at byte 4. */
const MP4_BYTES = new Uint8Array([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32])
const PNG_BASE64 = Buffer.from(PNG_BYTES).toString('base64')

const IMAGE_MODEL = 'wan2.5-t2i-preview'
const VIDEO_MODEL = 'wan2.5-t2v-preview'
const BASE_URL = 'https://dashscope.aliyuncs.com/api/v1'

interface Call {
  readonly url: string
  readonly init: RequestInit | undefined
}

interface FakeTransport {
  readonly env: DriverEnv
  readonly calls: Call[]
  readonly downloads: string[]
}

function rawConfig(): ProviderConfig {
  return {
    id: 'dashscope-test',
    label: '阿里云百炼',
    driver: 'dashscope',
    baseUrl: '',
    enabled: true,
    apiKeyEnv: '',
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
}

function resolvedProvider(): ResolvedProvider {
  return {
    id: 'dashscope-test',
    label: '阿里云百炼',
    driver: 'dashscope',
    baseUrl: BASE_URL,
    enabled: true,
    apiKeyEnv: 'DASHSCOPE_API_KEY',
    secretKeyEnv: '',
    authType: 'auto',
    headerName: 'Authorization',
    headerPrefix: '',
    queryParam: 'key',
    allowPrivate: false,
    headers: {},
    params: {},
    timeoutMs: 900_000,
    models: [],
    raw: rawConfig(),
  }
}

/** A fake `Response` with only the surface `requestText` reads. */
function jsonResponse(body: unknown, status = 200): Response {
  const text = typeof body === 'string' ? body : JSON.stringify(body)
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => text,
  } as unknown as Response
}

function makeTransport(
  responder: (url: string, init: RequestInit | undefined) => Response | Promise<Response>,
  options: { readonly extra?: Readonly<Record<string, unknown>> } = {},
): FakeTransport {
  const calls: Call[] = []
  const downloads: string[] = []
  const fetchImpl: FetchLike = async (url, init) => {
    calls.push({ url, init })
    return responder(url, init)
  }
  const env: DriverEnv = {
    provider: resolvedProvider(),
    secrets: { apiKey: 'test-key' },
    fetchImpl,
    sleep: async () => {},
    imageTimeoutMs: 60_000,
    videoTimeoutMs: 120_000,
    pollIntervalMs: 10,
    maxMediaBytes: 8 * 1024 * 1024,
    log: () => {},
    download: async (url) => {
      downloads.push(url)
      if (url.endsWith('.png')) return PNG_BYTES
      if (url.endsWith('.mp4')) return MP4_BYTES
      throw new Error(`unexpected download URL: ${url}`)
    },
    extra: options.extra ?? {},
  }
  return { env, calls, downloads }
}

function makeImage(overrides: {
  readonly prompt?: string
  readonly model?: string
  readonly size?: string
  readonly ratio?: string
  readonly references?: ImageRequest['references']
} = {}): ImageRequest {
  return {
    kind: 'image',
    prompt: overrides.prompt ?? '一只橘猫坐在窗台上',
    model: overrides.model ?? IMAGE_MODEL,
    size: overrides.size ?? '1024*1024',
    ratio: overrides.ratio ?? '1:1',
    references: overrides.references ?? [],
  }
}

function makeVideo(overrides: Partial<VideoRequest> = {}): VideoRequest {
  return {
    kind: 'video',
    prompt: overrides.prompt ?? '海浪拍打礁石',
    model: overrides.model ?? VIDEO_MODEL,
    mode: overrides.mode ?? 'text',
    size: overrides.size ?? '720P',
    ratio: overrides.ratio ?? '16:9',
    seconds: overrides.seconds ?? 5,
    ...(overrides.firstFrame === undefined ? {} : { firstFrame: overrides.firstFrame }),
    ...(overrides.lastFrame === undefined ? {} : { lastFrame: overrides.lastFrame }),
    references: overrides.references ?? [],
    ...(overrides.seed === undefined ? {} : { seed: overrides.seed }),
  }
}

function required<T>(value: T | undefined, message: string): T {
  if (value === undefined) throw new Error(message)
  return value
}

function headersOf(call: Call): Record<string, string> {
  return (call.init?.headers ?? {}) as Record<string, string>
}

function bodyOf(call: Call): Record<string, unknown> {
  return JSON.parse(String(call.init?.body)) as Record<string, unknown>
}

/** One `output.choices[0].message.content[]` answer carrying an image locator. */
function messageAnswer(image: string): Record<string, unknown> {
  return {
    output: {
      choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: [{ text: 'done' }, { image }] } }],
    },
  }
}

const IMAGE_URL = `${BASE_URL}/services/aigc/multimodal-generation/generation`
const VIDEO_URL = `${BASE_URL}/services/aigc/video-generation/video-synthesis`
const TASKS_BASE = `${BASE_URL}/tasks`

// ── Driver metadata ────────────────────────────────────────────────────────

describe('createDashscopeDriver', () => {
  it('advertises the documented identity, auth and seed models', () => {
    const driver = createDashscopeDriver()
    expect(driver.id).toBe('dashscope')
    expect(driver.label).toBe('阿里云百炼')
    expect(driver.kinds).toEqual(['image', 'video'])
    expect(driver.auth).toEqual({ defaultKind: 'bearer', supported: ['bearer', 'header'], secretRoles: ['apiKey'] })
    expect(driver.defaultBaseUrl).toBe(BASE_URL)
    expect(driver.defaultTimeoutMs).toBe(900_000)

    const image = required(driver.defaultModels.find((model) => model.kind === 'image'), 'image model')
    expect(image.id).toBe(IMAGE_MODEL)
    expect(image.sizes).toEqual(['1024*1024', '1280*1280', '1440*1440'])
    expect(image.ratios).toEqual(['1:1'])
    expect(image.maxImages).toBe(4)
    expect(image.extra).toBe('')

    const video = required(driver.defaultModels.find((model) => model.kind === 'video'), 'video model')
    expect(video.id).toBe(VIDEO_MODEL)
    expect(video.sizes).toEqual(['720P', '1080P'])
    expect(video.modes).toEqual(['text', 'image'])
    expect(video.seconds).toEqual([5, 10])
    expect(video.maxImages).toBe(1)
  })
})

// ── Images ─────────────────────────────────────────────────────────────────

describe('DashScope image generation', () => {
  it('POSTs input.messages/parameters and downloads the content[].image URL', async () => {
    const transport = makeTransport(() => jsonResponse(messageAnswer('https://cdn.example.com/out.png')), {
      extra: { prompt_extend: true },
    })
    const client = createDashscopeDriver().createClient(transport.env)

    const outcome = await client.generateImage(
      makeImage({ size: '1280x1280', references: [{ kind: 'image', url: 'https://cdn.example.com/ref.png' }] }),
    )

    const call = required(transport.calls.find((entry) => entry.url === IMAGE_URL), 'image POST')
    expect(call.init?.method).toBe('POST')
    expect(headersOf(call)['authorization']).toBe('Bearer test-key')
    expect(headersOf(call)['content-type']).toBe('application/json')

    const body = bodyOf(call)
    expect(body['model']).toBe(IMAGE_MODEL)
    expect(body['input']).toEqual({
      messages: [
        {
          role: 'user',
          content: [{ text: '一只橘猫坐在窗台上' }, { image: 'https://cdn.example.com/ref.png' }],
        },
      ],
    })
    expect(body['parameters']).toEqual({ size: '1280*1280', n: 1, prompt_extend: true })

    expect(transport.downloads).toEqual(['https://cdn.example.com/out.png'])
    expect(outcome.mediaType).toBe('image/png')
    expect(outcome.bytes).toEqual(PNG_BYTES)
  })

  it('decodes an inline base64 data: URI without downloading it', async () => {
    const transport = makeTransport(() => jsonResponse(messageAnswer(`data:image/png;base64,${PNG_BASE64}`)))
    const client = createDashscopeDriver().createClient(transport.env)

    const outcome = await client.generateImage(makeImage())

    expect(transport.downloads).toEqual([])
    expect(outcome.bytes).toEqual(PNG_BYTES)
    expect(outcome.mediaType).toBe('image/png')
  })

  it('falls back to output.results[0].url, then data[0].url', async () => {
    const byResults = makeTransport(() =>
      jsonResponse({ output: { results: [{ url: 'https://cdn.example.com/result.png' }] } }),
    )
    const first = await createDashscopeDriver().createClient(byResults.env).generateImage(makeImage())
    expect(byResults.downloads).toEqual(['https://cdn.example.com/result.png'])
    expect(first.mediaType).toBe('image/png')

    const byData = makeTransport(() => jsonResponse({ data: [{ url: 'https://cdn.example.com/data.png' }] }))
    const second = await createDashscopeDriver().createClient(byData.env).generateImage(makeImage())
    expect(byData.downloads).toEqual(['https://cdn.example.com/data.png'])
    expect(second.mediaType).toBe('image/png')
  })

  it('fails with a labelled error when no image locator is returned', async () => {
    const transport = makeTransport(() => jsonResponse({ output: { choices: [] } }))
    const client = createDashscopeDriver().createClient(transport.env)

    const error = await client.generateImage(makeImage()).catch((failure: unknown) => failure)

    expect(error).toBeInstanceOf(StudioError)
    expect((error as StudioError).code).toBe('upstream-failed')
    expect((error as StudioError).message).toContain('阿里云百炼')
  })
})

// ── Videos ─────────────────────────────────────────────────────────────────

describe('DashScope video generation', () => {
  it('POSTs async-synthesis, polls output.task_status and downloads output.video_url', async () => {
    let polls = 0
    const transport = makeTransport((url) => {
      if (url === VIDEO_URL) return jsonResponse({ output: { task_id: 't-1', task_status: 'PENDING' } })
      if (url === `${TASKS_BASE}/t-1`) {
        polls += 1
        if (polls === 1) return jsonResponse({ output: { task_id: 't-1', task_status: 'RUNNING' } })
        return jsonResponse({
          output: { task_id: 't-1', task_status: 'SUCCEEDED', video_url: 'https://cdn.example.com/out.mp4' },
        })
      }
      throw new Error(`unexpected URL: ${url}`)
    })
    const client = createDashscopeDriver().createClient(transport.env)

    const outcome = await client.generateVideo(
      makeVideo({ mode: 'image', firstFrame: 'https://cdn.example.com/first.png' }),
    )

    const submit = required(transport.calls.find((entry) => entry.url === VIDEO_URL), 'submit POST')
    expect(submit.init?.method).toBe('POST')
    expect(headersOf(submit)['authorization']).toBe('Bearer test-key')
    expect(headersOf(submit)['X-DashScope-Async']).toBe('enable')

    const body = bodyOf(submit)
    expect(body['model']).toBe(VIDEO_MODEL)
    expect(body['input']).toEqual({ prompt: '海浪拍打礁石', img_url: 'https://cdn.example.com/first.png' })
    expect(body['parameters']).toEqual({ resolution: '720P', ratio: '16:9', duration: 5 })

    const poll = required(transport.calls.find((entry) => entry.url === `${TASKS_BASE}/t-1`), 'poll GET')
    expect(poll.init?.method).toBe('GET')
    expect(headersOf(poll)['authorization']).toBe('Bearer test-key')

    expect(transport.downloads).toEqual(['https://cdn.example.com/out.mp4'])
    expect(outcome.mediaType).toBe('video/mp4')
    expect(outcome.bytes).toEqual(MP4_BYTES)
    expect(outcome.upstreamId).toBe('t-1')
    expect(polls).toBe(2)
  })

  it('maps a FAILED task_status to an upstream error naming the provider', async () => {
    const transport = makeTransport((url) => {
      if (url === VIDEO_URL) return jsonResponse({ output: { task_id: 't-2' } })
      return jsonResponse({ output: { task_status: 'FAILED', message: 'content moderation rejected', code: 'DataInspectionFailed' } })
    })
    const client = createDashscopeDriver().createClient(transport.env)

    const error = await client.generateVideo(makeVideo()).catch((failure: unknown) => failure)

    expect(error).toBeInstanceOf(StudioError)
    expect((error as StudioError).code).toBe('upstream-failed')
    expect((error as StudioError).message).toContain('阿里云百炼')
    expect((error as StudioError).message).toContain('content moderation rejected')
    expect(transport.downloads).toEqual([])
  })

  it('maps CANCELED to a labelled terminal failure', async () => {
    const transport = makeTransport((url) => {
      if (url === VIDEO_URL) return jsonResponse({ task_id: 't-3' } as Record<string, unknown>)
      return jsonResponse({ output: { task_status: 'CANCELED' } })
    })
    const client = createDashscopeDriver().createClient(transport.env)

    const error = await client.generateVideo(makeVideo()).catch((failure: unknown) => failure)

    expect(error).toBeInstanceOf(StudioError)
    expect((error as StudioError).code).toBe('upstream-failed')
    expect((error as StudioError).message).toContain('阿里云百炼')
  })
})
