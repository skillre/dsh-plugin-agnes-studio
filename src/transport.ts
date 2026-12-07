/**
 * Host ↔ Client transport: one exact Fetch route for RPC and one for media.
 *
 * Connection owns the Host/Origin check, the browser-session authentication and
 * the Peer scope; this module registers two exact `POST`/`GET` routes under
 * `/api` and only validates its own envelope and payload. No physical server,
 * no Express, and no second RPC channel is claimed.
 *
 * Media is served from its own GET route rather than embedded as Base64 in the
 * RPC value: a 4K PNG or a 12-second video would bloat every state response, and
 * a same-origin URL lets the browser stream, cache and range-request it. The
 * route requires the same authenticated Connection fence, so generated media is
 * not world-readable.
 */

import { z } from 'zod'
import { StudioError } from './errors.js'
import {
  ENDPOINT,
  MAX_CONFIGURED_MODELS,
  MAX_DELETE_IDS,
  MAX_MODEL_IMAGES,
  MAX_MODELS_PER_PROVIDER,
  MAX_PROVIDERS,
  MEDIA_PATH,
  PROVIDER_AUTH_KINDS,
  mediaIdFrom,
} from './types.js'
import type { StudioRequest, StudioResult } from './types.js'
import type { StudioRuntime } from './runtime.js'

/** Path of the exact RPC route, under the shared `/api` channel. */
export const EXECUTE_PATH = `/api/${ENDPOINT}`

/** One buffered exact Fetch route as the Connection registry accepts it. */
export interface FetchRoute {
  readonly path: string
  readonly methods: readonly ('GET' | 'HEAD' | 'POST')[]
  readonly requestBody: 'buffered'
  readonly fetch: (request: Request) => Promise<Response>
}

/** The Host Connection face this plugin depends on. */
export interface HostConnection {
  readonly fetch: { register(route: FetchRoute): () => Promise<void> }
}

/** The wire envelope Connection's browser RPC caller sends. */
const envelopeSchema = z.object({
  type: z.literal('client-request'),
  rpcId: z.string(),
  method: z.string(),
  payload: z.unknown(),
})

/**
 * One reference: a fetchable URL/data: URI, or a stored generation the Host
 * resolves. The two forms are separate members instead of optional fields so a
 * payload with both (or neither) is refused at the fence, not at the API.
 */
const referenceSchema = z.union([
  z
    .object({
      url: z.string().min(1).max(2_000_000),
      kind: z.enum(['image', 'video', 'audio']),
    })
    .strict(),
  z
    .object({
      generationId: z.string().min(1).max(128),
      kind: z.enum(['image', 'video', 'audio']),
    })
    .strict(),
])

const imageRequestSchema = z
  .object({
    kind: z.literal('image'),
    prompt: z.string().min(1).max(4000),
    model: z.string().min(1).max(120),
    provider: z.string().min(1).max(32).optional(),
    // Sizes and ratios are configurable per model, so the fence only checks that
    // a value exists; agnes.validateRequest refuses one the catalog does not
    // declare, with the accepted set in the message.
    size: z.string().min(1).max(64),
    ratio: z.string().min(1).max(64),
    references: z.array(referenceSchema).max(12),
  })
  .strict()

const videoRequestSchema = z
  .object({
    kind: z.literal('video'),
    prompt: z.string().min(1).max(4000),
    model: z.string().min(1).max(120),
    provider: z.string().min(1).max(32).optional(),
    mode: z.string().min(1).max(64),
    size: z.string().min(1).max(64),
    ratio: z.string().min(1).max(64),
    seconds: z.number().int().min(1).max(60),
    seed: z.number().int().min(0).optional(),
    references: z.array(referenceSchema).max(12),
  })
  .strict()

/** One model entry a Settings page may save. */
const modelConfigSchema = z
  .object({
    id: z.string().min(1).max(120),
    kind: z.enum(['image', 'video']),
    label: z.string().max(200),
    note: z.string().max(2000),
    sizes: z.array(z.string().min(1).max(64)).max(32),
    ratios: z.array(z.string().min(1).max(64)).max(32),
    modes: z.array(z.string().min(1).max(64)).max(16),
    seconds: z.array(z.number().int().min(1).max(60)).max(60),
    maxImages: z.number().int().min(0).max(MAX_MODEL_IMAGES),
    supportsVideoReference: z.boolean(),
    supportsAudioReference: z.boolean(),
  })
  .strict()

const providerModelSchema = z
  .object({
    id: z.string().min(1).max(160),
    kind: z.enum(['image', 'video']),
    label: z.string().max(200),
    note: z.string().max(2000),
    sizes: z.array(z.string().min(1).max(80)).max(32),
    ratios: z.array(z.string().min(1).max(64)).max(32),
    modes: z.array(z.string().min(1).max(64)).max(16),
    seconds: z.array(z.number().int().min(1).max(60)).max(60),
    maxImages: z.number().int().min(0).max(MAX_MODEL_IMAGES),
    supportsVideoReference: z.boolean(),
    supportsAudioReference: z.boolean(),
    extra: z.string().max(4000),
  })
  .strict()

const providerSchema = z
  .object({
    id: z.string().min(1).max(32),
    label: z.string().max(120),
    driver: z.string().min(1).max(32),
    baseUrl: z.string().max(2000),
    enabled: z.boolean(),
    apiKeyEnv: z.string().max(120),
    secretKeyEnv: z.string().max(120),
    authType: z.enum(PROVIDER_AUTH_KINDS as unknown as [string, ...string[]]),
    headerName: z.string().max(120),
    headerPrefix: z.string().max(64),
    queryParam: z.string().max(120),
    allowPrivate: z.boolean(),
    headers: z.string().max(4000),
    params: z.string().max(4000),
    timeoutMs: z.number().int().min(0).max(3_600_000),
    models: z.array(providerModelSchema).max(MAX_MODELS_PER_PROVIDER),
  })
  .strict()

const requestSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('state'), probeModels: z.boolean().optional() }).strict(),
  z.object({ action: z.literal('start'), request: z.union([imageRequestSchema, videoRequestSchema]), retryOf: z.string().min(1).max(128).optional() }).strict(),
  // `retryAll` turns on the Host-owned continuous retry loop for this attempt.
  // It is per-call rather than configuration-only so the panel can offer both
  // "retry once" and "keep retrying", and so a stale client keeps the old
  // single-shot behaviour instead of silently starting a long loop.
  z.object({ action: z.literal('retry'), id: z.string().min(1).max(128), retryAll: z.boolean().optional() }).strict(),
  z.object({ action: z.literal('cancel'), id: z.string().min(1).max(128) }).strict(),
  z.object({ action: z.literal('optimize'), prompt: z.string().min(1).max(4000), kind: z.enum(['image', 'video']) }).strict(),
  z.object({ action: z.literal('delete'), id: z.string().min(1).max(128) }).strict(),
  // The multi-select deletion: one request so the index is written once.
  z.object({ action: z.literal('deleteMany'), ids: z.array(z.string().min(1).max(128)).min(1).max(MAX_DELETE_IDS) }).strict(),
  z.object({ action: z.literal('clear') }).strict(),
  z.object({ action: z.literal('models') }).strict(),
  // `null` and `[]` both mean "use the shipped catalog"; an array replaces it.
  // An empty array is accepted so a page that removed every row behaves like
  // Reset instead of failing a save with a schema message the user cannot act on.
  z.object({ action: z.literal('saveModels'), models: z.array(modelConfigSchema).max(MAX_CONFIGURED_MODELS).nullable() }).strict(),
  z.object({ action: z.literal('providers') }).strict(),
  z
    .object({
      action: z.literal('saveProviders'),
      providers: z.array(providerSchema).max(MAX_PROVIDERS),
      defaultImageModel: z.string().max(200).optional(),
      defaultVideoModel: z.string().max(200).optional(),
    })
    .strict(),
  z.object({ action: z.literal('setProviderKey'), id: z.string().min(1).max(32), role: z.enum(['apiKey', 'secretKey']), value: z.string().max(4096).nullable() }).strict(),
  z.object({ action: z.literal('testProvider'), id: z.string().min(1).max(32), live: z.boolean().optional() }).strict(),
])

/** A JSON response with no-store caching; state is always live. */
function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return Response.json(body, { status, headers: { 'cache-control': 'no-store', ...headers } })
}

/** One server-response success envelope. */
function success(rpcId: string, value: unknown): Response {
  return json({ type: 'server-response', rpcId, result: { ok: true, value } })
}

/** One server-response failure envelope, using a stable plugin-owned code. */
function failure(rpcId: string, code: string, message: string, details: Record<string, unknown> = {}): Response {
  return json({ type: 'server-response', rpcId, result: { ok: false, error: { code: `agnes-studio/${code}`, message, details } } })
}

/** Recover the correlation id from any body shape so failures stay correlatable. */
function correlation(body: unknown): string {
  return body !== null && typeof body === 'object' && 'rpcId' in body && typeof (body as { rpcId?: unknown }).rpcId === 'string'
    ? ((body as { rpcId: string }).rpcId)
    : 'invalid-request'
}

/** Dispatch one validated request onto the runtime. */
async function dispatch(runtime: StudioRuntime, request: StudioRequest, signal: AbortSignal): Promise<StudioResult> {
  switch (request.action) {
    case 'state':
      return { state: await runtime.state({ probeModels: request.probeModels === true, signal }) }
    case 'start': {
      // Deliberately does NOT pass `signal`: that is the HTTP request's signal, and
      // tying the generation to it is exactly what made a job disappear when the
      // panel unmounted. The job belongs to the plugin Fiber instead.
      await runtime.start(request.request, request.retryOf === undefined ? {} : { retryOf: request.retryOf })
      return { state: await runtime.state() }
    }
    case 'retry': {
      // Rewriting the stored request from `params` would lose reference URLs, so
      // the record's own `request` is replayed. A record written before that field
      // existed cannot be retried faithfully; the error says so instead of
      // silently sending a different request.
      const record = (await runtime.state()).generations.find((entry) => entry.id === request.id)
      if (record === undefined) throw new StudioError('bad-request', '这条记录已经不存在了，无法重试。')
      if (record.request === undefined) {
        throw new StudioError('bad-request', '这条记录来自更早的版本，没有保存原始请求参数，请重新填写后再生成。')
      }
      await runtime.start(record.request, {
        retryOf: record.id,
        ...(request.retryAll === true ? { retryAll: true } : {}),
      })
      return { state: await runtime.state() }
    }
    case 'cancel': {
      await runtime.cancel(request.id)
      return { state: await runtime.state() }
    }
    case 'optimize': {
      const prompt = await runtime.optimize({ prompt: request.prompt, kind: request.kind }, { signal })
      return { state: await runtime.state(), prompt }
    }
    case 'delete': {
      await runtime.remove(request.id)
      return { state: await runtime.state() }
    }
    case 'deleteMany': {
      await runtime.removeMany(request.ids)
      return { state: await runtime.state() }
    }
    case 'clear': {
      await runtime.clear()
      return { state: await runtime.state() }
    }
    case 'models': {
      return { state: await runtime.state(), models: await runtime.modelsConfig() }
    }
    case 'saveModels': {
      const models = await runtime.saveModels(request.models)
      return { state: await runtime.state(), models }
    }
    case 'providers': {
      return { state: await runtime.state(), providers: await runtime.providersConfig() }
    }
    case 'saveProviders': {
      const providers = await runtime.saveProviders(request.providers, {
        ...(request.defaultImageModel === undefined ? {} : { image: request.defaultImageModel }),
        ...(request.defaultVideoModel === undefined ? {} : { video: request.defaultVideoModel }),
      })
      return { state: await runtime.state(), providers }
    }
    case 'setProviderKey': {
      const providers = await runtime.setProviderKey(request.id, request.role, request.value)
      return { state: await runtime.state(), providers }
    }
    case 'testProvider': {
      const test = await runtime.testProvider(request.id, request.live === true ? { live: true } : {})
      return { state: await runtime.state(), test }
    }
  }
}

/** Build the exact RPC route; every failure stays inside the envelope. */
export function createExecuteRoute(runtime: StudioRuntime): FetchRoute {
  return {
    path: EXECUTE_PATH,
    methods: ['POST'],
    requestBody: 'buffered',
    async fetch(request: Request): Promise<Response> {
      if (request.method !== 'POST' || new URL(request.url).pathname !== EXECUTE_PATH) return new Response('not found', { status: 404 })
      const contentType = request.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase()
      if (contentType !== 'application/json') return new Response('content type must be application/json', { status: 415 })
      let body: unknown
      let rawText = ''
      try {
        rawText = await request.text()
        body = JSON.parse(rawText)
      } catch {
        if (request.signal.aborted) return failure(correlation(body), 'cancelled', 'The request was cancelled before dispatch.')
        // A non-JSON body still carries an rpcId often enough to correlate; a
        // bare 400 makes the Client report a transport failure instead of a
        // structured error it can display.
        const recovered = /"rpcId"\s*:\s*"([^"]+)"/.exec(rawText)?.[1]
        if (recovered !== undefined) return failure(recovered, 'bad-request', 'The request body is not JSON.')
        return new Response('body is not JSON', { status: 400 })
      }
      if (request.signal.aborted) return failure(correlation(body), 'cancelled', 'The request was cancelled before dispatch.')
      const envelope = envelopeSchema.safeParse(body)
      if (!envelope.success) return failure(correlation(body), 'bad-request', 'Invalid client-request message.')
      const message = envelope.data
      if (message.method !== ENDPOINT) return failure(message.rpcId, 'bad-request', 'RPC method does not match the agnes-studio endpoint.')
      const parsed = requestSchema.safeParse(message.payload)
      if (!parsed.success) {
        const first = parsed.error.issues[0]
        return failure(message.rpcId, 'bad-request', first?.message ?? 'Invalid agnes-studio request.', {
          issues: parsed.error.issues.slice(0, 4),
        })
      }
      try {
        request.signal.throwIfAborted()
        return success(message.rpcId, await dispatch(runtime, parsed.data as StudioRequest, request.signal))
      } catch (error) {
        // A StudioError is authored for the user; anything else is a Host fault
        // whose text must not become UI copy.
        if (error instanceof StudioError) {
          return failure(correlation(body), error.code, error.message.slice(0, 2000), {
            ...error.details,
            ...(error.retryable ? { retryable: true } : {}),
          })
        }
        if (request.signal.aborted) return failure(correlation(body), 'cancelled', 'The request was cancelled.')
        return failure(correlation(body), 'internal', '生成本身遇到了内部错误，请查看 Host 日志。')
      }
    },
  }
}

/**
 * Parse one single-range `Range: bytes=…` header.
 *
 * Returns `undefined` for an absent or malformed header (serve the whole body),
 * a resolved window for a satisfiable range, or `'unsatisfiable'` for a range
 * that starts past the end (answer 416). Multi-range requests are answered with
 * the whole body, which is always a valid response.
 */
export function parseRange(header: string | null, total: number): { start: number; end: number } | 'unsatisfiable' | undefined {
  if (header === null) return undefined
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim())
  if (match === null) return undefined
  const [, rawStart, rawEnd] = match
  if (rawStart === undefined || rawEnd === undefined) return undefined
  if (rawStart === '' && rawEnd === '') return undefined
  if (rawStart === '') {
    // Suffix range: the last N bytes.
    const length = Number(rawEnd)
    if (!Number.isFinite(length) || length <= 0) return undefined
    return { start: Math.max(0, total - length), end: total - 1 }
  }
  const start = Number(rawStart)
  if (!Number.isFinite(start) || start >= total) return 'unsatisfiable'
  const end = rawEnd === '' ? total - 1 : Math.min(Number(rawEnd), total - 1)
  if (!Number.isFinite(end) || end < start) return undefined
  return { start, end }
}

/** Build the exact media route; HEAD is answered without a body. */
export function createMediaRoute(runtime: StudioRuntime): FetchRoute {
  return {
    path: MEDIA_PATH,
    methods: ['GET', 'HEAD'],
    requestBody: 'buffered',
    async fetch(request: Request): Promise<Response> {
      const method = request.method
      if (method !== 'GET' && method !== 'HEAD') return new Response('method not allowed', { status: 405, headers: { allow: 'GET, HEAD' } })
      const url = new URL(request.url)
      // The registry matches this exact pathname for every id; the id comes from
      // `?id=` and is re-validated by the store before any file is touched.
      if (url.pathname !== MEDIA_PATH) return new Response('not found', { status: 404 })
      const id = mediaIdFrom(url.search)
      if (id === undefined) return new Response('not found', { status: 404 })
      const media = await runtime.readMedia(id)
      if (media === undefined) return new Response('not found', { status: 404 })
      const total = media.bytes.byteLength
      const headers: Record<string, string> = {
        'content-type': media.mediaType,
        'content-length': String(total),
        // Generated artifacts are immutable per id; a long cache is safe.
        'cache-control': 'private, max-age=86400, immutable',
        'x-content-type-options': 'nosniff',
        // Without range support a WebKit <video> cannot seek, and Safari may
        // refuse to play at all. One satisfiable range is enough for seeking.
        'accept-ranges': 'bytes',
      }
      if (method === 'HEAD') return new Response(null, { status: 200, headers })
      const range = parseRange(request.headers.get('range'), total)
      if (range === 'unsatisfiable') {
        return new Response(null, { status: 416, headers: { 'content-range': `bytes */${String(total)}` } })
      }
      if (range !== undefined) {
        const slice = media.bytes.subarray(range.start, range.end + 1)
        return new Response(slice, {
          status: 206,
          headers: { ...headers, 'content-length': String(slice.byteLength), 'content-range': `bytes ${String(range.start)}-${String(range.end)}/${String(total)}` },
        })
      }
      return new Response(media.bytes, { status: 200, headers })
    },
  }
}
