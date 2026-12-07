/**
 * Provider authentication.
 *
 * Most vendors take a plain `Authorization: Bearer <key>`, but the fleet already
 * spans four other shapes: a custom header (`x-goog-api-key`, `x-key`), a header
 * with a prefix (fal's `Authorization: Key <key>`), a query parameter (Gemini's
 * `?key=`), and Kling's per-call HS256 JWT signed from an access/secret pair.
 * Modelling them here keeps every driver free of auth copy-paste.
 */

import { createHmac } from 'node:crypto'
import type { DriverAuthInfo, ProviderAuthKind } from '../types.js'
import type { DriverSecrets, ResolvedProvider } from './types.js'

/** The auth kind actually used: an explicit override, else the driver default. */
export function effectiveAuthKind(provider: ResolvedProvider, auth: DriverAuthInfo): ProviderAuthKind {
  if (provider.authType !== 'auto') return provider.authType
  return auth.defaultKind
}

/** Base64url without padding, as JWT requires. */
function base64url(value: string | Buffer): string {
  const buffer = typeof value === 'string' ? Buffer.from(value, 'utf8') : value
  return buffer.toString('base64').replace(/=+$/g, '').replace(/\+/g, '-').replace(/\//g, '_')
}

/**
 * Sign one Kling-style HS256 JWT.
 *
 * The token lifetime is deliberately short (30 min) and `nbf` is backdated a
 * few seconds so a small clock skew between host and vendor does not reject a
 * freshly minted token.
 */
export function signHs256Jwt(accessKey: string, secretKey: string, nowSeconds: number = Math.floor(Date.now() / 1000)): string {
  const header = base64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))
  const payload = base64url(JSON.stringify({ iss: accessKey, exp: nowSeconds + 1800, nbf: nowSeconds - 5 }))
  const signature = createHmac('sha256', secretKey).update(`${header}.${payload}`).digest()
  return `${header}.${payload}.${base64url(signature)}`
}

/**
 * The headers one request needs.
 *
 * `jwt-hmac` re-signs on every call: a 30-minute token cached across a long video
 * poll would go stale mid-task.
 */
export function authHeaders(
  provider: ResolvedProvider,
  secrets: DriverSecrets,
  auth: DriverAuthInfo,
  nowSeconds?: number,
): Record<string, string> {
  const kind = effectiveAuthKind(provider, auth)
  switch (kind) {
    case 'bearer':
      return { authorization: `Bearer ${secrets.apiKey}` }
    case 'header': {
      const name = provider.headerName.trim() !== '' ? provider.headerName.trim() : (auth.defaultHeader ?? 'Authorization')
      return { [name]: `${provider.headerPrefix}${secrets.apiKey}` }
    }
    case 'query':
    case 'none':
      return {}
    case 'jwt-hmac': {
      if (secrets.secretKey === undefined || secrets.secretKey === '') {
        throw new Error('JWT 认证需要 Access Key 与 Secret Key 两把密钥。')
      }
      return { authorization: `Bearer ${signHs256Jwt(secrets.apiKey, secrets.secretKey, nowSeconds)}` }
    }
    case 'auto':
      // `auto` is resolved before this point; treating it as bearer is the least
      // surprising fallback for a driver that forgot to declare a default.
      return { authorization: `Bearer ${secrets.apiKey}` }
  }
}

/** Add query-string authentication when the provider uses it. */
export function withAuthQuery(url: string, provider: ResolvedProvider, secrets: DriverSecrets, auth: DriverAuthInfo): string {
  if (effectiveAuthKind(provider, auth) !== 'query') return url
  const param = provider.queryParam.trim() !== '' ? provider.queryParam.trim() : (auth.defaultQueryParam ?? 'key')
  const parsed = new URL(url)
  parsed.searchParams.set(param, secrets.apiKey)
  return parsed.toString()
}

/** Whether the provider needs a second secret at all. */
export function needsSecretKey(auth: DriverAuthInfo): boolean {
  return auth.secretRoles.includes('secretKey')
}
