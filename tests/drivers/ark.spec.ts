/**
 * Ark driver tests.
 *
 * Hermetic: a fake `fetchImpl` answers canned JSON, a fake `sleep` resolves
 * instantly, and `env.download` hands back pre-baked PNG/MP4 bytes. Nothing here
 * touches the network or a real timer.
 */

import { describe, expect, it } from 'vitest'

import { StudioError } from '../../src/errors.js'
import type { DriverEnv, FetchLike, ResolvedProvider } from '../../src/providers/types.js'
import type { ProviderConfig, ImageRequest, VideoRequest } from '../../src/types.js'
import { createArkDriver } from '../../src/providers/drivers/ark.js'

// ── Fixtures ───────────────────────────────────────────────────────────────

/** Minimal valid PNG header (enough for `sniffMediaType`). */
const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00])
/** Fake ISO-BMFF/MP4 header: `ftyp` at byte 4. */
const MP4_BYTES = new Uint8Array([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32])
const PNG_BASE64 = Buffer.from(PNG_BYTES).toString('base64')

const IMAGE_MODEL = 'doubao-seedream-4-0-250828'
const VIDEO_MODEL = 'doubao-seedance-1-0-pro-250528'
const BASE_URL = 'https://ark.cn-beijing.volces.com/api/v3'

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
    id: 'ark-test',
    label: '火山方舟',
    driver: 'ark',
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
    id: 'ark-test',
    label: '火山方舟',
    driver: 'ark',
    baseUrl: BASE_URL,
    enabled: true,
    apiKeyEnv: 'ARK_API_KEY',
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
  readonly seed?: number
} = {}): ImageRequest & { readonly seed?: number } {
  return {
    kind: 'image',
    prompt: overrides.prompt ?? '一只橘猫坐在窗台上',
    model: overrides.model ?? IMAGE_MODEL,
    size: overrides.size ?? '2K',
    ratio: overrides.ratio ?? '1:1',
    references: overrides.references ?? [],
    ...(overrides.seed === undefined ? {} : { seed: overrides.seed }),
  }
}

function makeVideo(overrides: Partial<VideoRequest> = {}): VideoRequest {
  return {
    kind: 'video',
    prompt: overrides.prompt ?? '海浪拍打礁石',
    model: overrides.model ?? VIDEO_MODEL,
    mode: overrides.mode ?? 'text',
    size: overrides.size ?? '720p',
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

/** The Ark image request URL, without the query string. */
const IMAGE_URL = `${BASE_URL}/images/generations`
const TASKS_URL = `${BASE_URL}/contents/generations/tasks`

// ── Driver metadata ────────────────────────────────────────────────────────

describe('createArkDriver', () => {
  it('advertises the documented identity, auth and seed models', () => {
    const driver = createArkDriver()
    expect(driver.id).toBe('ark')
    expect(driver.label).toBe('火山方舟')
    expect(driver.kinds).toEqual(['image', 'video'])
    expect(driver.auth).toEqual({ defaultKind: 'bearer', supported: ['bearer', 'header'], secretRoles: ['apiKey'] })
    expect(driver.defaultBaseUrl).toBe(BASE_URL)
    expect(driver.defaultTimeoutMs).toBe(900_000)

    const image = required(driver.defaultModels.find((model) => model.kind === 'image'), 'image model')
    expect(image.id).toBe(IMAGE_MODEL)
    expect(image.sizes).toEqual(['1K', '2K', '4K'])
    expect(image.maxImages).toBe(8)
    expect(image.extra).toBe('')

    const video = required(driver.defaultModels.find((model) => model.kind === 'video'), 'video model')
    expect(video.id).toBe(VIDEO_MODEL)
    expect(video.sizes).toEqual(['480p', '720p', '1080p'])
    expect(video.modes).toEqual(['text', 'image', 'keyframe'])
    expect(video.seconds).toEqual([3, 5, 10])
    expect(video.maxImages).toBe(2)
  })
})

// ── Images ─────────────────────────────────────────────────────────────────

describe('Ark image generation', () => {
  it('POSTs the normalized body and downloads data[0].url', async () => {
    const transport = makeTransport(
      () => jsonResponse({ data: [{ url: 'https://cdn.example.com/out.png' }] }),
      { extra: { model: 'evil-model', prompt: 'hijacked', sequential_image_generation: 'disabled' } },
    )
    const client = createArkDriver().createClient(transport.env)

    const outcome = await client.generateImage(
      makeImage({
        size: '2048x2048',
        seed: 42,
        references: [
          { kind: 'image', url: 'https://cdn.example.com/ref-a.png' },
          { kind: 'image', url: 'https://cdn.example.com/ref-b.png' },
        ],
      }),
    )

    const call = required(transport.calls.find((entry) => entry.url === IMAGE_URL), 'image POST')
    expect(call.init?.method).toBe('POST')
    expect(headersOf(call)['authorization']).toBe('Bearer test-key')
    expect(headersOf(call)['content-type']).toBe('application/json')

    const body = bodyOf(call)
    // Driver-owned fields survive `extra`; extra-only fields are merged in.
    expect(body['model']).toBe(IMAGE_MODEL)
    expect(body['prompt']).toBe('一只橘猫坐在窗台上')
    expect(body['size']).toBe('2048x2048')
    expect(body['watermark']).toBe(false)
    expect(body['response_format']).toBe('url')
    expect(body['seed']).toBe(42)
    expect(body['image']).toEqual(['https://cdn.example.com/ref-a.png', 'https://cdn.example.com/ref-b.png'])
    expect(body['sequential_image_generation']).toBe('disabled')

    expect(transport.downloads).toEqual(['https://cdn.example.com/out.png'])
    expect(outcome.mediaType).toBe('image/png')
    expect(outcome.bytes).toEqual(PNG_BYTES)
    expect(outcome.upstreamId).toBeUndefined()
  })

  it('decodes data[0].b64_json without a second network hop', async () => {
    const transport = makeTransport(() => jsonResponse({ data: [{ b64_json: PNG_BASE64 }] }))
    const client = createArkDriver().createClient(transport.env)

    const outcome = await client.generateImage(makeImage({ size: '1k' }))

    const body = bodyOf(required(transport.calls[0], 'image POST'))
    // The tier is normalized to Ark's uppercase form.
    expect(body['size']).toBe('1K')
    expect(transport.downloads).toEqual([])
    expect(outcome.bytes).toEqual(PNG_BYTES)
    expect(outcome.mediaType).toBe('image/png')
    // No references: the optional `image` field stays out of the body entirely.
    expect(body).not.toHaveProperty('image')
  })

  it('refuses a reference that was never resolved to a URL', async () => {
    const transport = makeTransport(() => jsonResponse({ data: [{ url: 'https://cdn.example.com/out.png' }] }))
    const client = createArkDriver().createClient(transport.env)

    const error = await client
      .generateImage(makeImage({ references: [{ kind: 'image', generationId: 'gen-1' }] }))
      .catch((failure: unknown) => failure)

    expect(error).toBeInstanceOf(StudioError)
    expect((error as StudioError).code).toBe('invalid-reference')
    expect(transport.calls).toEqual([])
  })
})

// ── Videos ─────────────────────────────────────────────────────────────────

describe('Ark video generation', () => {
  it('submits the content array, polls to success and downloads content.video_url', async () => {
    let polls = 0
    const transport = makeTransport((url) => {
      if (url === TASKS_URL) return jsonResponse({ id: 'task-1' })
      if (url === `${TASKS_URL}/task-1`) {
        polls += 1
        if (polls === 1) return jsonResponse({ id: 'task-1', status: 'running' })
        return jsonResponse({
          id: 'task-1',
          status: 'succeeded',
          content: { video_url: 'https://cdn.example.com/out.mp4' },
        })
      }
      throw new Error(`unexpected URL: ${url}`)
    })
    const client = createArkDriver().createClient(transport.env)

    const outcome = await client.generateVideo(
      makeVideo({
        mode: 'keyframe',
        seed: 7,
        firstFrame: 'https://cdn.example.com/first.png',
        lastFrame: 'https://cdn.example.com/last.png',
        references: [{ kind: 'image', url: 'https://cdn.example.com/style.png' }],
      }),
    )

    const submit = required(transport.calls.find((entry) => entry.url === TASKS_URL), 'task POST')
    expect(submit.init?.method).toBe('POST')
    expect(headersOf(submit)['authorization']).toBe('Bearer test-key')

    const body = bodyOf(submit)
    expect(body['model']).toBe(VIDEO_MODEL)
    expect(body['ratio']).toBe('16:9')
    expect(body['resolution']).toBe('720p')
    expect(body['duration']).toBe(5)
    expect(body['seed']).toBe(7)
    expect(body['content']).toEqual([
      { type: 'text', text: '海浪拍打礁石' },
      { type: 'image_url', image_url: { url: 'https://cdn.example.com/first.png' }, role: 'first_frame' },
      { type: 'image_url', image_url: { url: 'https://cdn.example.com/last.png' }, role: 'last_frame' },
      { type: 'image_url', image_url: { url: 'https://cdn.example.com/style.png' }, role: 'reference_image' },
    ])

    const poll = required(transport.calls.find((entry) => entry.url === `${TASKS_URL}/task-1`), 'poll GET')
    expect(poll.init?.method).toBe('GET')
    expect(headersOf(poll)['authorization']).toBe('Bearer test-key')

    expect(transport.downloads).toEqual(['https://cdn.example.com/out.mp4'])
    expect(outcome.mediaType).toBe('video/mp4')
    expect(outcome.bytes).toEqual(MP4_BYTES)
    expect(outcome.upstreamId).toBe('task-1')
    expect(polls).toBe(2)
  })

  it('maps a terminal failure to an upstream error naming the provider', async () => {
    const transport = makeTransport((url) => {
      if (url === TASKS_URL) return jsonResponse({ id: 'task-2' })
      return jsonResponse({ id: 'task-2', status: 'failed', error: { message: 'content rejected by moderation' } })
    })
    const client = createArkDriver().createClient(transport.env)

    const error = await client.generateVideo(makeVideo()).catch((failure: unknown) => failure)

    expect(error).toBeInstanceOf(StudioError)
    expect((error as StudioError).code).toBe('upstream-failed')
    expect((error as StudioError).message).toContain('火山方舟')
    expect((error as StudioError).message).toContain('content rejected by moderation')
    expect(transport.downloads).toEqual([])
  })

  it('rejects a succeeded task with no downloadable URL', async () => {
    const transport = makeTransport((url) => {
      if (url === TASKS_URL) return jsonResponse({ id: 'task-3' })
      return jsonResponse({ id: 'task-3', status: 'succeeded', content: {} })
    })
    const client = createArkDriver().createClient(transport.env)

    const error = await client.generateVideo(makeVideo()).catch((failure: unknown) => failure)

    expect(error).toBeInstanceOf(StudioError)
    expect((error as StudioError).code).toBe('upstream-failed')
    expect((error as StudioError).message).toContain('火山方舟')
  })
})

// ── Model catalog and probe ────────────────────────────────────────────────

describe('Ark model list and probe', () => {
  it('lists models and reports a healthy probe', async () => {
    const transport = makeTransport(() =>
      jsonResponse({ object: 'list', data: [{ id: 'doubao-seedream-4-0-250828' }, { id: 'doubao-seedance-1-0-pro-250528' }] }),
    )
    const client = createArkDriver().createClient(transport.env)

    const listed = await required(client.listModels, 'listModels').call(client)
    expect(listed).toEqual({ models: ['doubao-seedream-4-0-250828', 'doubao-seedance-1-0-pro-250528'] })

    const call = required(transport.calls[0], 'models GET')
    expect(call.url).toBe(`${BASE_URL}/models`)
    expect(call.init?.method).toBe('GET')
    expect(headersOf(call)['authorization']).toBe('Bearer test-key')

    const probed = await required(client.probe, 'probe').call(client)
    expect(probed.ok).toBe(true)
    expect(probed.message).toContain('火山方舟')
  })

  it('never throws from listModels when the endpoint fails', async () => {
    const transport = makeTransport(() => jsonResponse({ error: { message: 'boom' } }, 500))
    const client = createArkDriver().createClient(transport.env)

    const listed = await required(client.listModels, 'listModels').call(client)
    expect(listed.models).toEqual([])
    expect(listed.error).toContain('火山方舟')

    const probed = await required(client.probe, 'probe').call(client)
    expect(probed.ok).toBe(false)
  })
})
