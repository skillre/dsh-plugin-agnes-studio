/**
 * Shared HTTP plumbing for provider drivers.
 *
 * Every vendor differs in paths and fields, but they agree on the hard parts:
 * a cancellation-aware timeout, turning an HTTP failure into a user-facing
 * failure code, never leaking the key into an error message, and downloading a
 * result URL with a hard size cap. Those live here once.
 */

import { extractDetail, StudioError } from '../errors.js'
import { isImageMediaType, isVideoMediaType, sniffMediaType } from '../agnes.js'
import type { DriverEnv, FetchLike } from './types.js'

/** Replace every known secret (and its usual presentations) before display. */
export function redactSecrets(text: string, secrets: readonly string[]): string {
  let result = text
  for (const secret of secrets) {
    if (typeof secret !== 'string' || secret.trim().length < 4) continue
    result = result.split(secret).join('[redacted]')
  }
  // Also blanket-redact bearer-shaped tokens, so a body echoing a header value is
  // covered even when the secret was not passed in.
  return result.replace(/(Bearer|Key)\s+[A-Za-z0-9._~+/=-]{8,}/gi, '$1 [redacted]')
}

/** Whether a hostname points into a private/loopback/link-local network. */
export function isPrivateHostname(hostname: string): boolean {
  const host = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '')
  if (host === 'localhost' || host.endsWith('.localhost') || host === '::1') return true
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host)
  if (ipv4 !== null) {
    const first = Number(ipv4[1])
    const second = Number(ipv4[2])
    if (first === 10 || first === 127 || first === 0) return true
    if (first === 169 && second === 254) return true
    if (first === 172 && second >= 16 && second <= 31) return true
    if (first === 192 && second === 168) return true
    return false
  }
  const ipv6 = host.replace(/^\[|\]$/g, '')
  return ipv6 === '::1' || ipv6.startsWith('fc') || ipv6.startsWith('fd') || ipv6.startsWith('fe80')
}

/**
 * Refuse an endpoint that is not a plain HTTPS public address, unless the user
 * explicitly allowed a private one (a local inference server).
 */
export function assertEndpoint(baseUrl: string, allowPrivate: boolean): void {
  let url: URL
  try {
    url = new URL(baseUrl)
  } catch {
    throw new StudioError('invalid-parameter', `供应商地址不是合法 URL：${baseUrl.slice(0, 120)}`)
  }
  if (url.username !== '' || url.password !== '') {
    throw new StudioError('invalid-parameter', '供应商地址不能在 URL 里携带用户名/密码，请把密钥填到 API Key 字段。')
  }
  if (url.protocol === 'https:') return
  // Plain HTTP is allowed only when the user explicitly opted in, which is what
  // makes a local inference server (ComfyUI, Ollama, a LAN gateway) usable.
  if (url.protocol === 'http:' && allowPrivate) return
  throw new StudioError('invalid-parameter', '供应商地址必须是 HTTPS；本地服务请显式开启「允许私网地址」。')
}

/** Combine the caller signal with a timeout, keeping both abort reasons. */
export function withTimeout(signal: AbortSignal | undefined, timeoutMs: number): AbortSignal {
  const timeout = AbortSignal.timeout(Math.max(1, Math.floor(timeoutMs)))
  const anyOf = (AbortSignal as unknown as { any?: (signals: AbortSignal[]) => AbortSignal }).any
  if (typeof anyOf === 'function') return signal === undefined ? timeout : anyOf.call(AbortSignal, [signal, timeout])
  if (signal === undefined) return timeout
  const controller = new AbortController()
  const abort = (): void => controller.abort()
  if (signal.aborted) controller.abort()
  else signal.addEventListener('abort', abort, { once: true })
  timeout.addEventListener('abort', abort, { once: true })
  return controller.signal
}

/** Translate a network throw into the plugin's failure vocabulary. */
function transportFailure(error: unknown, callerSignal: AbortSignal | undefined, label: string): StudioError {
  if (callerSignal?.aborted === true) return new StudioError('cancelled', '请求已取消。')
  const name = error instanceof Error ? error.name : ''
  if (name === 'TimeoutError') return new StudioError('timeout', `${label}请求超时，请稍后重试或降低规格。`, {}, true)
  if (name === 'AbortError') return new StudioError('cancelled', '请求已取消。')
  const message = error instanceof Error ? error.message : String(error)
  return new StudioError('upstream-failed', `无法连接 ${label}：${message.slice(0, 200)}`, {}, true)
}

/**
 * Map an upstream HTTP status onto the plugin's codes.
 *
 * Kept separate from the Agnes-specific mapper in `errors.ts` because the
 * message must name the provider, while the codes stay the same so the dashboard
 * and tools treat every vendor alike.
 */
export function upstreamFailure(status: number, body: string, label: string, secrets: readonly string[] = []): StudioError {
  const detail = redactSecrets(extractDetail(body), secrets)
  const suffix = detail === '' ? '' : `：${detail}`
  if (status === 402 || (status === 403 && /quota|balance|insufficient|credit/i.test(detail === '' ? body : detail))) {
    return new StudioError('quota-exceeded', `${label} 账户余额或配额不足，无法完成这次生成${suffix}。`, { upstreamStatus: status })
  }
  if (status === 401 || status === 403) {
    return new StudioError('unauthorized', `${label} 的 API Key 无效或没有该模型的权限（HTTP ${status}）${suffix}`, {
      upstreamStatus: status,
    })
  }
  if (status === 429) {
    return new StudioError('rate-limited', `${label} 限流或队列已满（HTTP 429）${suffix}`, { upstreamStatus: status }, true)
  }
  if (status === 503 && /queue|capacity|full/i.test(detail === '' ? body : detail)) {
    return new StudioError('queue-full', `${label} 当前排队已满，稍后重试即可${suffix}`, { upstreamStatus: status }, true)
  }
  if (status >= 500) {
    return new StudioError('upstream-failed', `${label} 服务暂时不可用（HTTP ${status}）${suffix}`, { upstreamStatus: status }, true)
  }
  if (status === 400 || status === 404 || status === 422) {
    return new StudioError('invalid-parameter', `${label} 拒绝了这次请求（HTTP ${status}）${suffix}`, { upstreamStatus: status })
  }
  return new StudioError('upstream-failed', `${label} 请求失败（HTTP ${status}）${suffix}`, { upstreamStatus: status })
}

/** One JSON request; returns the raw text so a driver can parse defensively. */
export async function requestText(
  env: DriverEnv,
  options: {
    readonly method?: 'GET' | 'POST' | 'DELETE'
    readonly url: string
    readonly headers?: Readonly<Record<string, string>>
    readonly body?: unknown
    readonly timeoutMs: number
    readonly secrets?: readonly string[]
  },
): Promise<{ status: number; text: string }> {
  const signal = withTimeout(env.signal, options.timeoutMs)
  const headers: Record<string, string> = { ...(options.headers ?? {}) }
  let body: string | undefined
  if (options.body !== undefined) {
    headers['content-type'] = 'application/json'
    body = JSON.stringify(options.body)
  }
  let response: Response
  try {
    response = await env.fetchImpl(options.url, {
      method: options.method ?? 'POST',
      headers,
      ...(body === undefined ? {} : { body }),
      signal,
    })
  } catch (error) {
    throw transportFailure(error, env.signal, env.provider.label)
  }
  const text = await response.text().catch((error: unknown) => {
    throw transportFailure(error, env.signal, env.provider.label)
  })
  if (!response.ok) throw upstreamFailure(response.status, text, env.provider.label, options.secrets ?? [env.secrets.apiKey, env.secrets.secretKey ?? ''])
  return { status: response.status, text }
}

/** Parse a JSON body, failing with a precise message instead of leaking a SyntaxError. */
export function parseJson<T = unknown>(text: string, label: string): T {
  try {
    return JSON.parse(text) as T
  } catch {
    throw new StudioError('upstream-failed', `${label} 返回了无法解析的响应（不是 JSON）。`)
  }
}

/** Read a response body with a hard byte cap. */
async function readBounded(response: Response, maxBytes: number, signal: AbortSignal): Promise<Uint8Array> {
  const declared = Number(response.headers.get('content-length') ?? '')
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new StudioError('too-large', `生成结果超过大小上限（${Math.round(maxBytes / 1024 / 1024)} MB）。`)
  }
  if (response.body === null) {
    const buffer = new Uint8Array(await response.arrayBuffer())
    if (buffer.byteLength > maxBytes) throw new StudioError('too-large', '生成结果超过大小上限。')
    return buffer
  }
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    for (;;) {
      if (signal.aborted) throw new StudioError('cancelled', '请求已取消。')
      const { done, value } = await reader.read()
      if (done) break
      if (value === undefined) continue
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined)
        throw new StudioError('too-large', `生成结果超过大小上限（${Math.round(maxBytes / 1024 / 1024)} MB）。`)
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  const merged = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    merged.set(chunk, offset)
    offset += chunk.byteLength
  }
  return merged
}

/**
 * Download one result artifact.
 *
 * A GET is idempotent, so a flaky transfer is retried a bounded number of times:
 * generation already succeeded upstream, and throwing away a paid-for render on a
 * mid-body socket close is strictly worse than one more try.
 */
export async function downloadArtifact(
  env: DriverEnv,
  url: string,
  options: { readonly timeoutMs?: number; readonly headers?: Readonly<Record<string, string>>; readonly signal?: AbortSignal } = {},
): Promise<Uint8Array> {
  if (url === '') throw new StudioError('upstream-failed', `${env.provider.label} 没有返回可下载的地址。`)
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    throw new StudioError('upstream-failed', `${env.provider.label} 返回了无法识别的下载地址。`)
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new StudioError('upstream-failed', `${env.provider.label} 返回了不支持的下载协议。`)
  }
  const timeoutMs = options.timeoutMs ?? env.videoTimeoutMs
  const callerSignal = options.signal ?? env.signal
  let lastError: StudioError | undefined
  for (let attempt = 0; attempt < 3; attempt += 1) {
    if (attempt > 0) await env.sleep(400 * attempt, callerSignal)
    const signal = withTimeout(callerSignal, timeoutMs)
    let response: Response
    try {
      response = await env.fetchImpl(url, { method: 'GET', headers: { ...(options.headers ?? {}) }, signal })
    } catch (error) {
      lastError = transportFailure(error, callerSignal, env.provider.label)
      if (lastError.code === 'cancelled') throw lastError
      continue
    }
    if (!response.ok) {
      lastError = new StudioError('download-failed', `下载生成结果失败（HTTP ${response.status}）。`, {}, response.status >= 500)
      if (response.status < 500) throw lastError
      continue
    }
    try {
      return await readBounded(response, env.maxMediaBytes, signal)
    } catch (error) {
      if (error instanceof StudioError && error.code === 'too-large') throw error
      lastError = error instanceof StudioError ? error : new StudioError('download-failed', '下载生成结果时连接中断。', {}, true)
      if (lastError.code === 'cancelled') throw lastError
      continue
    }
  }
  throw lastError ?? new StudioError('download-failed', '下载生成结果失败。', {}, true)
}

/** Assert the downloaded bytes are the media kind the caller expected. */
export function assertMedia(
  bytes: Uint8Array,
  expected: 'image' | 'video',
  label: string,
): { bytes: Uint8Array; mediaType: string } {
  const mediaType = sniffMediaType(bytes)
  const ok = expected === 'image' ? isImageMediaType(mediaType) : isVideoMediaType(mediaType)
  if (!ok) {
    throw new StudioError('upstream-failed', `${label} 返回的内容不是可识别的${expected === 'image' ? '图片' : '视频'}格式。`)
  }
  return { bytes, mediaType }
}

/** The fetch callable a driver should use (injectable for tests). */
export function fetcher(env: DriverEnv): FetchLike {
  return env.fetchImpl
}

/**
 * One authenticated binary request (a file/asset endpoint that returns bytes).
 *
 * OpenAI's `/videos/{id}/content` and a few vendor download routes require the
 * same Authorization header as the API call, so the shared bounded reader is
 * exposed here instead of duplicating it in each driver.
 */
export async function requestBytes(
  env: DriverEnv,
  options: {
    readonly url: string
    readonly headers?: Readonly<Record<string, string>>
    readonly timeoutMs: number
    readonly signal?: AbortSignal
  },
): Promise<Uint8Array> {
  const caller = options.signal ?? env.signal
  const signal = withTimeout(caller, options.timeoutMs)
  let response: Response
  try {
    response = await env.fetchImpl(options.url, { method: 'GET', headers: { ...(options.headers ?? {}) }, signal })
  } catch (error) {
    throw transportFailure(error, caller, env.provider.label)
  }
  if (!response.ok) {
    const text = await response.text().catch(() => '')
    throw upstreamFailure(response.status, text, env.provider.label, [env.secrets.apiKey, env.secrets.secretKey ?? ''])
  }
  return readBounded(response, env.maxMediaBytes, signal)
}
