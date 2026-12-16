// node --test src/main/platformAuthHelpers.test.mjs
import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import {
  DEFAULT_PLATFORM_URL,
  normalizePlatformUrl,
  generatePkcePair,
  generateState,
  sanitizeDeviceLabel,
  buildAppAuthUrl,
  buildMultipartFile
} from './platformAuthHelpers.js'

test('normalizePlatformUrl handles valid https, loopback dev overrides, and invalid inputs', () => {
  assert.equal(normalizePlatformUrl(undefined), DEFAULT_PLATFORM_URL)
  assert.equal(normalizePlatformUrl(''), DEFAULT_PLATFORM_URL)
  assert.equal(normalizePlatformUrl('   '), DEFAULT_PLATFORM_URL)
  assert.equal(normalizePlatformUrl('not-a-url'), DEFAULT_PLATFORM_URL)
  assert.equal(normalizePlatformUrl('ftp://app.fleshnote.org'), DEFAULT_PLATFORM_URL)
  assert.equal(normalizePlatformUrl('http://app.fleshnote.org'), DEFAULT_PLATFORM_URL)
  assert.equal(normalizePlatformUrl('http://example.com:8080'), DEFAULT_PLATFORM_URL)
  assert.equal(normalizePlatformUrl('https://user:pass@app.fleshnote.org'), DEFAULT_PLATFORM_URL)
  assert.equal(normalizePlatformUrl('https://app.fleshnote.org?foo=bar'), DEFAULT_PLATFORM_URL)

  assert.equal(normalizePlatformUrl('https://app.fleshnote.org/'), 'https://app.fleshnote.org')
  assert.equal(normalizePlatformUrl('  https://staging.fleshnote.org///  '), 'https://staging.fleshnote.org')
  assert.equal(normalizePlatformUrl('http://127.0.0.1:8080/'), 'http://127.0.0.1:8080')
  assert.equal(normalizePlatformUrl('http://localhost:3000///'), 'http://localhost:3000')
})

test('generatePkcePair creates a 43-char base64url verifier and matching S256 challenge', () => {
  const { verifier, challenge } = generatePkcePair()
  assert.equal(verifier.length, 43)
  assert.match(verifier, /^[A-Za-z0-9_-]{43}$/)
  assert.match(challenge, /^[A-Za-z0-9_-]{43}$/)
  const expectedChallenge = crypto.createHash('sha256').update(verifier, 'ascii').digest('base64url')
  assert.equal(challenge, expectedChallenge)

  const second = generatePkcePair()
  assert.notEqual(second.verifier, verifier)
})

test('generateState creates a 32-char base64url random state', () => {
  const state1 = generateState()
  const state2 = generateState()
  assert.equal(state1.length, 32)
  assert.match(state1, /^[A-Za-z0-9_-]{32}$/)
  assert.notEqual(state1, state2)
})

test('sanitizeDeviceLabel strips control chars, trims, caps at 80, and falls back to Desktop', () => {
  assert.equal(sanitizeDeviceLabel(undefined), 'Desktop')
  assert.equal(sanitizeDeviceLabel(''), 'Desktop')
  assert.equal(sanitizeDeviceLabel(' \n\t\r\x00\x1f\x7f '), 'Desktop')
  assert.equal(sanitizeDeviceLabel('  My\x00 Laptop\n1  '), 'My Laptop1')
  const longName = 'A'.repeat(120)
  assert.equal(sanitizeDeviceLabel(longName), 'A'.repeat(80))
})

test('buildAppAuthUrl constructs expected desktop PKCE query parameters', () => {
  const urlStr = buildAppAuthUrl({
    baseUrl: 'https://app.fleshnote.org/',
    redirectUri: 'http://127.0.0.1:54321/callback',
    codeChallenge: 'abcDEF123_-xyz',
    state: 'stateValue123456',
    deviceName: 'My Workstation'
  })
  const parsed = new URL(urlStr)
  assert.equal(parsed.origin, 'https://app.fleshnote.org')
  assert.equal(parsed.pathname, '/auth/app')
  assert.equal(parsed.searchParams.get('client'), 'desktop')
  assert.equal(parsed.searchParams.get('redirect_uri'), 'http://127.0.0.1:54321/callback')
  assert.equal(parsed.searchParams.get('code_challenge'), 'abcDEF123_-xyz')
  assert.equal(parsed.searchParams.get('code_challenge_method'), 'S256')
  assert.equal(parsed.searchParams.get('state'), 'stateValue123456')
  assert.equal(parsed.searchParams.get('device'), 'My Workstation')

  const withoutDevice = new URL(
    buildAppAuthUrl({
      baseUrl: 'http://127.0.0.1:8080',
      redirectUri: 'http://127.0.0.1:54321/callback',
      codeChallenge: 'abcDEF123_-xyz',
      state: 'stateValue123456',
      deviceName: '   '
    })
  )
  assert.equal(withoutDevice.searchParams.has('device'), false)
})

test('buildMultipartFile formats CRLF boundaries, escapes filename quotes/newlines, and preserves binary bytes', () => {
  const binary = Buffer.from([0x00, 0x01, 0xff, 0xfe, 0x41, 0x42])
  const { contentType, body } = buildMultipartFile({
    fieldName: 'file',
    filename: 'my "novel"\r\ninjected: hdr\n.flptm',
    contentType: 'application/octet-stream',
    data: binary
  })

  assert.match(contentType, /^multipart\/form-data; boundary=----FleshNoteBoundary[0-9a-f]{32}$/)
  const boundary = contentType.split('boundary=')[1]
  const text = body.toString('latin1')

  assert.ok(text.startsWith(`--${boundary}\r\n`))
  assert.ok(text.includes('Content-Disposition: form-data; name="file"; filename="my \\"novel\\" injected: hdr .flptm"\r\n'))
  assert.ok(text.includes('Content-Type: application/octet-stream\r\n\r\n'))
  assert.ok(text.endsWith(`\r\n--${boundary}--\r\n`))

  const headerEnd = body.indexOf(Buffer.from('\r\n\r\n')) + 4
  const footerStart = body.lastIndexOf(Buffer.from(`\r\n--${boundary}--`))
  assert.deepEqual(body.subarray(headerEnd, footerStart), binary)
})
