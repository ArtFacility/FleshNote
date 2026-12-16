// Pure helpers for app.fleshnote.org PKCE auth and proof uploads.
// Kept free of Electron so they can be tested standalone:
// node --test src/main/platformAuthHelpers.test.mjs

import crypto from 'crypto'

export const DEFAULT_PLATFORM_URL = 'https://app.fleshnote.org'

/**
 * Normalizes a platform base URL override.
 * Accepts https:// URLs or loopback http:// (127.0.0.1 / localhost) for local dev.
 * Falls back to DEFAULT_PLATFORM_URL for anything invalid, empty, or non-https remote.
 */
export function normalizePlatformUrl(raw) {
  if (typeof raw !== 'string') return DEFAULT_PLATFORM_URL
  const trimmed = raw.trim().replace(/\/+$/, '')
  if (!trimmed) return DEFAULT_PLATFORM_URL
  let parsed
  try {
    parsed = new URL(trimmed)
  } catch {
    return DEFAULT_PLATFORM_URL
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    return DEFAULT_PLATFORM_URL
  }
  const isHttps = parsed.protocol === 'https:' && Boolean(parsed.hostname)
  const isLoopbackHttp =
    parsed.protocol === 'http:' &&
    (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost')
  if (!isHttps && !isLoopbackHttp) return DEFAULT_PLATFORM_URL
  const path = parsed.pathname.replace(/\/+$/, '')
  return `${parsed.origin}${path}`
}

/** Generates a PKCE S256 verifier (32 random bytes, 43 base64url chars) and challenge. */
export function generatePkcePair() {
  const verifier = crypto.randomBytes(32).toString('base64url')
  const challenge = crypto.createHash('sha256').update(verifier, 'ascii').digest('base64url')
  return { verifier, challenge }
}

/** Generates a 24-byte random base64url OAuth state token (32 chars). */
export function generateState() {
  return crypto.randomBytes(24).toString('base64url')
}

/** Strips ASCII control characters, trims, caps at 80 chars, and defaults to 'Desktop'. */
export function sanitizeDeviceLabel(hostname) {
  if (typeof hostname !== 'string') return 'Desktop'
  let cleaned = ''
  for (let i = 0; i < hostname.length; i++) {
    const code = hostname.charCodeAt(i)
    if (code >= 0x20 && code !== 0x7f) {
      cleaned += hostname[i]
    }
  }
  cleaned = cleaned.trim()
  if (!cleaned) return 'Desktop'
  const chars = Array.from(cleaned)
  return chars.length > 80 ? chars.slice(0, 80).join('') : cleaned
}

/** Builds the browser authorization URL for desktop PKCE login. */
export function buildAppAuthUrl({ baseUrl, redirectUri, codeChallenge, state, deviceName }) {
  const base = normalizePlatformUrl(baseUrl)
  const url = new URL(`${base}/auth/app`)
  url.searchParams.set('client', 'desktop')
  url.searchParams.set('redirect_uri', redirectUri)
  url.searchParams.set('code_challenge', codeChallenge)
  url.searchParams.set('code_challenge_method', 'S256')
  url.searchParams.set('state', state)
  if (typeof deviceName === 'string' && deviceName.trim()) {
    url.searchParams.set('device', deviceName.trim())
  }
  return url.toString()
}

function escapeDispositionValue(value, fallback) {
  const str = typeof value === 'string' ? value : ''
  const noCtrl = str.replace(/[\r\n\0]+/g, ' ').trim() || fallback
  return noCtrl.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
}

/** Builds a multipart/form-data body with CRLF boundaries for a single file upload. */
export function buildMultipartFile({ fieldName, filename, contentType, data }) {
  const boundary = `----FleshNoteBoundary${crypto.randomBytes(16).toString('hex')}`
  const safeField = escapeDispositionValue(fieldName, 'file')
  const safeFilename = escapeDispositionValue(filename, 'upload.bin')
  const partType =
    typeof contentType === 'string' && contentType.trim()
      ? contentType.replace(/[\r\n\0]+/g, '').trim()
      : 'application/octet-stream'

  const header =
    `--${boundary}\r\n` +
    `Content-Disposition: form-data; name="${safeField}"; filename="${safeFilename}"\r\n` +
    `Content-Type: ${partType}\r\n\r\n`
  const footer = `\r\n--${boundary}--\r\n`

  const payload = Buffer.isBuffer(data) ? data : Buffer.from(data)
  return {
    contentType: `multipart/form-data; boundary=${boundary}`,
    body: Buffer.concat([Buffer.from(header, 'utf8'), payload, Buffer.from(footer, 'utf8')])
  }
}
