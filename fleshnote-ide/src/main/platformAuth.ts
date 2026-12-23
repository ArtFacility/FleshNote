import { BrowserWindow, safeStorage, shell } from 'electron'
import crypto from 'crypto'
import fs from 'fs'
import http from 'http'
import os from 'os'
import { join } from 'path'
import {
  buildAppAuthUrl,
  buildMultipartFile,
  generatePkcePair,
  generateState,
  normalizePlatformUrl,
  sanitizeDeviceLabel
} from './platformAuthHelpers'

const LOGIN_TIMEOUT_MS = 3 * 60 * 1000
const REFRESH_SKEW_MS = 60 * 1000

export type StorageMode = 'keychain' | 'memory'

export interface PlatformUser {
  sub?: string
  handle?: string
  username?: string
  email_verified?: boolean
  [key: string]: unknown
}

export interface PlatformStatusResult {
  logged_in: boolean
  user: PlatformUser | null
  storage: StorageMode
  base_url: string
  offline?: boolean
}

export interface PlatformErrorResult {
  status: 'error'
  code: string
  message: string
}

export type PlatformLoginResult =
  | { status: 'ok'; user: PlatformUser | null; storage: StorageMode; base_url: string }
  | { status: 'cancelled' }
  | { status: 'timeout' }
  | PlatformErrorResult

export interface PublishEntryInput {
  local_id: string | number
  title: string
  body: unknown
  entry_id?: string | null
}

export interface PlatformProof {
  id?: string
  chapters?: unknown
  link_active?: unknown
  public_id?: unknown
  [key: string]: unknown
}

export interface PlatformReviewProject {
  id: string
  title: string
  desktop_id: string
  created_at?: string
  version?: number
  notes_published_at?: string | null
  snapshot_size?: number
  storage_bytes?: number
  [key: string]: unknown
}

export interface PlatformReviewSendScope {
  entities?: boolean
  with_secrets?: boolean
  plot?: boolean
  chapter_ids?: string[] | null
}

export interface PlatformReviewLinkOptions {
  expiry_days?: number
  reviewer_label?: string
  reviewer_handle?: string
  locked?: boolean
  chapter_ids?: string[]
}

export interface PlatformManager {
  readonly baseUrl: string
  getStatus: () => Promise<PlatformStatusResult>
  login: (focusWin?: BrowserWindow | null) => Promise<PlatformLoginResult>
  cancelLogin: () => { status: 'ok' }
  logout: () => Promise<{ status: 'ok' }>
  listWorks: () => Promise<
    { status: 'ok'; works: unknown; taxonomy: unknown } | PlatformErrorResult
  >
  getWork: (workId: string) => Promise<{ status: 'ok'; work: unknown } | PlatformErrorResult>
  createWork: (payload: {
    title: string
    genre_main?: string
    language?: string
    format?: string
  }) => Promise<{ status: 'ok'; work: unknown } | PlatformErrorResult>
  listProofs: () => Promise<
    { status: 'ok'; proofs: unknown[]; pool: unknown; handle: string } | PlatformErrorResult
  >
  updateProof: (payload: {
    proof_id: string
    link_active?: boolean
    on_profile?: boolean
  }) => Promise<
    { status: 'ok'; proof: PlatformProof | null; public_url: string | null } | PlatformErrorResult
  >
  deleteProof: (proofId: string) => Promise<{ status: 'ok' } | PlatformErrorResult>
  uploadFlptmBuffer: (
    buf: Buffer,
    filename?: string
  ) => Promise<
    | {
        status: 'ok'
        proof: PlatformProof | null
        already_uploaded: boolean
        url: string | null
      }
    | PlatformErrorResult
  >
  publishFlptm: (payload: {
    project_path: string
    chapter_ids?: Array<string | number> | null
    mode?: string
    filename?: string
    link_active?: boolean
    on_profile?: boolean
    replace_proof_id?: string | null
  }) => Promise<
    | {
        status: 'ok'
        proof: PlatformProof | null
        already_uploaded: boolean
        replaced: boolean
        url: string | null
        public_url: string | null
        share_warning?: string
        replace_warning?: string
      }
    | PlatformErrorResult
  >
  publishChapters: (payload: {
    project_path: string
    work_id: string
    entries: PublishEntryInput[]
    attach_proof?: boolean
    flptm_mode?: string
    filename?: string
  }) => Promise<
    | {
        status: 'ok'
        work_id: string
        work_url: string
        entries: Array<{
          local_id: string | number
          entry_id: string
          created: boolean
          updated_at: string | null
          warning?: string
        }>
        proof: PlatformProof | null
        proof_url: string | null
      }
    | PlatformErrorResult
  >
  listReviewProjects: () => Promise<
    { status: 'ok'; projects: PlatformReviewProject[] } | PlatformErrorResult
  >
  sendReviewToPlatform: (payload: {
    project_path: string
    filename?: string
    scope?: PlatformReviewSendScope
    create_link?: boolean
    link_options?: PlatformReviewLinkOptions
  }) => Promise<
    | {
        status: 'ok'
        project_id: string
        version: number
        dashboard_url: string
        feedback_url: string
        link_url?: string
        link_expires_at?: string
        link_warning?: string
      }
    | PlatformErrorResult
  >
  pullPlatformFeedback: (payload: {
    project_path: string
    desktop_id?: string
    platform_project_id?: string
  }) => Promise<
    | {
        status: 'ok'
        unpublished: boolean
        version: number | null
        platform_project_id: string
        feedback_url: string
        results: unknown[]
      }
    | PlatformErrorResult
  >
}

export interface CreatePlatformAuthDeps {
  getAppVersion: () => string
  userDataPath: string
  backendPost: (path: string, body: object) => Promise<unknown>
}

interface StoredAuthBlob {
  v: number
  enc: string
  data: string
}

interface DecryptedAuthPayload {
  refresh_token: string
  session_id?: string | null
  user?: PlatformUser | null
}

type RefreshResult =
  | { ok: true }
  | { ok: false; reason: 'unauthorized'; status: number; code: string }
  | { ok: false; reason: 'server'; status: number; code: string }
  | { ok: false; reason: 'network'; error: unknown }

const ERROR_MESSAGES: Record<string, string> = {
  email_unverified: 'Verify your email on app.fleshnote.org before publishing.',
  handle_required: 'Set a handle on app.fleshnote.org before publishing.',
  account_suspended: 'This account is currently suspended.',
  proof_pool_empty: 'Monthly proof upload limit reached.',
  proof_invalid: 'Proof verification failed.',
  not_a_flptm: 'Exported file is not a valid .flptm proof.',
  file_too_large: 'File exceeds the maximum allowed upload size.',
  not_logged_in: 'Please log in to app.fleshnote.org.',
  invalid_refresh: 'Session expired. Please log in again.',
  refresh_reused: 'Session expired. Please log in again.',
  invalid_grant: 'Login code expired or invalid. Please try again.',
  rate_limited: 'Too many requests. Please wait a moment and try again.',
  work_limit_reached: 'Daily publishing limit reached.',
  title_invalid: 'Title is invalid.',
  moderation_hold: 'This chapter is currently held for moderation.',
  not_found: 'Item not found on app.fleshnote.org.',
  birth_date_required: 'Set your birth date on app.fleshnote.org/welcome before continuing.',
  quota_exceeded: 'Your app.fleshnote.org review project limit has been reached.',
  storage_full: 'Your app.fleshnote.org review storage quota is full.',
  project_limit_reached: 'Maximum number of review projects reached for your plan.',
  storage_limit_reached: 'Platform review storage limit reached.',
  not_published: 'The reviewer has not published their feedback yet.',
  bad_archive: 'The exported project archive could not be read by the platform.',
  unreadable_file: 'The uploaded project file could not be read.'
}

function mapPlatformError(status: number, data: unknown, fallbackMessage?: string): PlatformErrorResult {
  const obj = data && typeof data === 'object' ? (data as Record<string, unknown>) : null
  const code = typeof obj?.error === 'string' && obj.error ? obj.error : `http_${status}`
  const rawMsg = typeof obj?.message === 'string' && obj.message ? obj.message : undefined
  const message = ERROR_MESSAGES[code] || rawMsg || fallbackMessage || `Request failed (${status})`
  return { status: 'error', code, message }
}

async function safeJson(res: Response): Promise<unknown> {
  try {
    return await res.json()
  } catch {
    return null
  }
}

function htmlPage(title: string, bodyText: string): string {
  const esc = (s: string): string =>
    s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
  return (
    `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${esc(title)}</title>` +
    `<style>body{font-family:system-ui,sans-serif;background:#12121a;color:#e8e6e1;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0}p{font-size:15px}</style>` +
    `</head><body><p>${esc(bodyText)}</p></body></html>`
  )
}

function pickChapterKey(
  proofChapters: unknown,
  entryTitle: string,
  entryLocalId: string | number,
  entryCount: number
): string {
  if (!Array.isArray(proofChapters) || proofChapters.length === 0) {
    return ''
  }
  const normalizedTitle = (entryTitle || '').trim().toLowerCase()
  for (const ch of proofChapters) {
    if (typeof ch === 'string') {
      if (ch.trim().toLowerCase() === normalizedTitle && normalizedTitle !== '') {
        return ch
      }
    } else if (ch && typeof ch === 'object') {
      const obj = ch as { key?: unknown; title?: unknown }
      const key = typeof obj.key === 'string' ? obj.key : ''
      const title = typeof obj.title === 'string' ? obj.title : ''
      if (normalizedTitle && title.trim().toLowerCase() === normalizedTitle) {
        return key || title
      }
      if (normalizedTitle && key.trim().toLowerCase() === normalizedTitle) {
        return key || title
      }
    }
  }
  if (proofChapters.length === 1 && entryCount === 1) {
    const only = proofChapters[0]
    if (typeof only === 'string') return only || ''
    if (only && typeof only === 'object') {
      const obj = only as { key?: unknown; title?: unknown }
      if (typeof obj.key === 'string' && obj.key) return obj.key
      if (typeof obj.title === 'string' && obj.title) return obj.title
    }
    return ''
  }
  return entryLocalId !== undefined && entryLocalId !== null ? String(entryLocalId) : ''
}

export function createPlatformAuth({ getAppVersion, userDataPath, backendPost }: CreatePlatformAuthDeps): PlatformManager {
  const baseUrl = normalizePlatformUrl(process.env.FLESHNOTE_PLATFORM_URL)
  const storagePath = join(userDataPath, 'platform-auth.enc')

  let loaded = false
  let refreshToken: string | null = null
  let sessionId: string | null = null
  let cachedUser: PlatformUser | null = null
  let accessToken: string | null = null
  let accessExpiresAt = 0
  let refreshInFlight: Promise<RefreshResult> | null = null
  let pendingLogin: { cancel: () => void } | null = null

  const getStorageMode = (): StorageMode =>
    safeStorage.isEncryptionAvailable() ? 'keychain' : 'memory'

  const userAgent = (): string => `FleshNoteIDE/${getAppVersion()} (${process.platform})`

  function ensureLoaded(): void {
    if (loaded) return
    loaded = true
    if (!fs.existsSync(storagePath)) return
    if (!safeStorage.isEncryptionAvailable()) return
    try {
      const parsed = JSON.parse(fs.readFileSync(storagePath, 'utf8')) as StoredAuthBlob
      if (parsed?.v !== 1 || parsed?.enc !== 'safeStorage' || typeof parsed?.data !== 'string') {
        return
      }
      const decrypted = safeStorage.decryptString(Buffer.from(parsed.data, 'base64'))
      const payload = JSON.parse(decrypted) as DecryptedAuthPayload
      if (typeof payload?.refresh_token === 'string' && payload.refresh_token) {
        refreshToken = payload.refresh_token
        sessionId = typeof payload.session_id === 'string' ? payload.session_id : null
        cachedUser = payload.user ?? null
      }
    } catch {
      // Corrupt or undecryptable blob: ignore and stay logged out.
    }
  }

  function saveSession(): void {
    if (!refreshToken) return
    if (!safeStorage.isEncryptionAvailable()) return
    const payload: DecryptedAuthPayload = {
      refresh_token: refreshToken,
      session_id: sessionId,
      user: cachedUser
    }
    const encrypted = safeStorage.encryptString(JSON.stringify(payload))
    const blob: StoredAuthBlob = {
      v: 1,
      enc: 'safeStorage',
      data: encrypted.toString('base64')
    }
    const tmpPath = `${storagePath}.tmp`
    fs.writeFileSync(tmpPath, JSON.stringify(blob), { encoding: 'utf8', mode: 0o600 })
    fs.renameSync(tmpPath, storagePath)
  }

  function clearSession(): void {
    loaded = true
    refreshToken = null
    sessionId = null
    cachedUser = null
    accessToken = null
    accessExpiresAt = 0
    try {
      if (fs.existsSync(storagePath)) fs.unlinkSync(storagePath)
    } catch {
      /* ignore */
    }
    try {
      const tmpPath = `${storagePath}.tmp`
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath)
    } catch {
      /* ignore */
    }
  }

  async function refreshAccessToken(): Promise<RefreshResult> {
    if (refreshInFlight) return refreshInFlight
    refreshInFlight = (async (): Promise<RefreshResult> => {
      ensureLoaded()
      if (!refreshToken) {
        return { ok: false, reason: 'unauthorized', status: 401, code: 'not_logged_in' }
      }
      let res: Response
      try {
        res = await fetch(`${baseUrl}/api/auth/app/refresh`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'User-Agent': userAgent()
          },
          body: JSON.stringify({ refresh_token: refreshToken })
        })
      } catch (error) {
        return { ok: false, reason: 'network', error }
      }
      const data = (await safeJson(res)) as Record<string, unknown> | null
      if (res.status === 401) {
        clearSession()
        return {
          ok: false,
          reason: 'unauthorized',
          status: 401,
          code: typeof data?.error === 'string' ? data.error : 'invalid_refresh'
        }
      }
      if (!res.ok) {
        return {
          ok: false,
          reason: 'server',
          status: res.status,
          code: typeof data?.error === 'string' ? data.error : `http_${res.status}`
        }
      }
      if (typeof data?.refresh_token !== 'string' || typeof data?.access_token !== 'string') {
        return { ok: false, reason: 'server', status: 500, code: 'invalid_response' }
      }
      refreshToken = data.refresh_token
      accessToken = data.access_token
      const expiresIn = typeof data.expires_in === 'number' && data.expires_in > 0 ? data.expires_in : 3600
      accessExpiresAt = Date.now() + expiresIn * 1000
      if (typeof data.session_id === 'string') sessionId = data.session_id
      if (data.user && typeof data.user === 'object') {
        cachedUser = data.user as PlatformUser
      }
      saveSession()
      return { ok: true }
    })().finally(() => {
      refreshInFlight = null
    })
    return refreshInFlight
  }

  async function authedFetch(path: string, init: RequestInit = {}): Promise<Response> {
    ensureLoaded()
    if (!accessToken || Date.now() >= accessExpiresAt - REFRESH_SKEW_MS) {
      if (!refreshToken && !accessToken) {
        return new Response(JSON.stringify({ error: 'not_logged_in' }), {
          status: 401,
          headers: { 'Content-Type': 'application/json' }
        })
      }
      const ref = await refreshAccessToken()
      if (!ref.ok) {
        if (ref.reason === 'network') throw ref.error
        return new Response(JSON.stringify({ error: ref.code }), {
          status: ref.status,
          headers: { 'Content-Type': 'application/json' }
        })
      }
    }

    const doFetch = (token: string): Promise<Response> => {
      const headers = new Headers(init.headers)
      headers.set('Authorization', `Bearer ${token}`)
      headers.set('User-Agent', userAgent())
      return fetch(`${baseUrl}${path}`, { ...init, headers })
    }

    const first = await doFetch(accessToken!)
    if (first.status !== 401) return first

    const retryRef = await refreshAccessToken()
    if (!retryRef.ok) {
      if (retryRef.reason === 'network') throw retryRef.error
      return new Response(JSON.stringify({ error: retryRef.code }), {
        status: retryRef.status,
        headers: { 'Content-Type': 'application/json' }
      })
    }
    return doFetch(accessToken!)
  }

  function cancelLogin(): { status: 'ok' } {
    if (pendingLogin) {
      pendingLogin.cancel()
      pendingLogin = null
    }
    return { status: 'ok' }
  }

  async function login(focusWin?: BrowserWindow | null): Promise<PlatformLoginResult> {
    cancelLogin()
    ensureLoaded()

    const { verifier, challenge } = generatePkcePair()
    const state = generateState()
    const deviceName = sanitizeDeviceLabel(os.hostname())

    return await new Promise<PlatformLoginResult>((resolve) => {
      let settled = false
      let timer: NodeJS.Timeout | null = null
      let redirectUri = ''

      const closeServer = (): void => {
        if (timer) {
          clearTimeout(timer)
          timer = null
        }
        if (pendingLogin === handle) {
          pendingLogin = null
        }
        try {
          server.close()
          server.closeAllConnections?.()
        } catch {
          /* ignore */
        }
      }

      const finish = (result: PlatformLoginResult): void => {
        if (settled) return
        settled = true
        closeServer()
        resolve(result)
      }

      const handle = {
        cancel: () => finish({ status: 'cancelled' })
      }
      pendingLogin = handle

      const server = http.createServer(async (req, res) => {
        const reqUrl = new URL(req.url || '/', 'http://127.0.0.1')
        if (req.method !== 'GET' || reqUrl.pathname !== '/callback') {
          res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', Connection: 'close' })
          res.end('Not found')
          return
        }

        const gotState = reqUrl.searchParams.get('state') || ''
        const expectedBuf = Buffer.from(state, 'utf8')
        const gotBuf = Buffer.from(gotState, 'utf8')
        const stateValid =
          expectedBuf.length === gotBuf.length && crypto.timingSafeEqual(expectedBuf, gotBuf)

        if (!stateValid) {
          res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8', Connection: 'close' })
          res.end(htmlPage('FleshNote IDE', 'Invalid login state. Please try again from FleshNote IDE.'))
          finish({ status: 'error', code: 'state_mismatch', message: 'Invalid login state.' })
          return
        }

        const errParam = reqUrl.searchParams.get('error')
        if (errParam) {
          const cancelled = errParam === 'access_denied' || errParam === 'cancelled'
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', Connection: 'close' })
          res.end(
            htmlPage(
              'FleshNote IDE',
              cancelled ? 'Login cancelled. You can close this tab.' : 'Login failed. You can close this tab.'
            )
          )
          finish(
            cancelled
              ? { status: 'cancelled' }
              : {
                  status: 'error',
                  code: errParam,
                  message: reqUrl.searchParams.get('error_description') || errParam
                }
          )
          return
        }

        const code = reqUrl.searchParams.get('code')
        if (!code) {
          res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8', Connection: 'close' })
          res.end(htmlPage('FleshNote IDE', 'Missing authorization code.'))
          finish({ status: 'error', code: 'missing_code', message: 'Missing authorization code.' })
          return
        }

        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', Connection: 'close' })
        res.end(htmlPage('FleshNote IDE', 'Connected to FleshNote IDE. You can close this tab.'))

        if (settled) return
        settled = true
        closeServer()

        try {
          const tokenRes = await fetch(`${baseUrl}/api/auth/app/token`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'User-Agent': userAgent()
            },
            body: JSON.stringify({
              code,
              code_verifier: verifier,
              redirect_uri: redirectUri
            })
          })
          const tokenData = (await safeJson(tokenRes)) as Record<string, unknown> | null
          if (!tokenRes.ok || typeof tokenData?.access_token !== 'string' || typeof tokenData?.refresh_token !== 'string') {
            resolve(mapPlatformError(tokenRes.status, tokenData, 'Login failed.'))
            return
          }

          loaded = true
          accessToken = tokenData.access_token
          refreshToken = tokenData.refresh_token
          const expiresIn =
            typeof tokenData.expires_in === 'number' && tokenData.expires_in > 0
              ? tokenData.expires_in
              : 3600
          accessExpiresAt = Date.now() + expiresIn * 1000
          sessionId = typeof tokenData.session_id === 'string' ? tokenData.session_id : null
          cachedUser =
            tokenData.user && typeof tokenData.user === 'object'
              ? (tokenData.user as PlatformUser)
              : null
          saveSession()

          if (focusWin && !focusWin.isDestroyed()) {
            if (focusWin.isMinimized()) focusWin.restore()
            focusWin.focus()
          }
          resolve({
            status: 'ok',
            user: cachedUser,
            storage: getStorageMode(),
            base_url: baseUrl
          })
        } catch (err) {
          resolve({
            status: 'error',
            code: 'network_error',
            message: err instanceof Error ? err.message : 'Network error during login.'
          })
        }
      })

      server.once('error', (err) => {
        finish({
          status: 'error',
          code: 'loopback_error',
          message: err instanceof Error ? err.message : 'Failed to start local login listener.'
        })
      })

      timer = setTimeout(() => {
        finish({ status: 'timeout' })
      }, LOGIN_TIMEOUT_MS)

      server.listen(0, '127.0.0.1', () => {
        const addr = server.address()
        if (!addr || typeof addr === 'string' || addr.port < 1024) {
          finish({
            status: 'error',
            code: 'loopback_port_invalid',
            message: 'Could not bind a valid local callback port.'
          })
          return
        }
        redirectUri = `http://127.0.0.1:${addr.port}/callback`
        const authUrl = buildAppAuthUrl({
          baseUrl,
          redirectUri,
          codeChallenge: challenge,
          state,
          deviceName
        })
        shell.openExternal(authUrl).catch((err) => {
          finish({
            status: 'error',
            code: 'open_external_failed',
            message: err instanceof Error ? err.message : 'Failed to open browser.'
          })
        })
      })
    })
  }

  async function getStatus(): Promise<PlatformStatusResult> {
    ensureLoaded()
    const storage = getStorageMode()
    if (!refreshToken) {
      return { logged_in: false, user: null, storage, base_url: baseUrl }
    }
    try {
      const res = await authedFetch('/api/me')
      if (res.status === 401) {
        clearSession()
        return { logged_in: false, user: null, storage, base_url: baseUrl }
      }
      if (!res.ok) {
        if (cachedUser) {
          return { logged_in: true, user: cachedUser, storage, base_url: baseUrl, offline: true }
        }
        return { logged_in: false, user: null, storage, base_url: baseUrl }
      }
      const user = (await safeJson(res)) as PlatformUser | null
      if (user) {
        cachedUser = user
        saveSession()
      }
      return { logged_in: true, user: cachedUser, storage, base_url: baseUrl }
    } catch {
      if (refreshToken && cachedUser) {
        return { logged_in: true, user: cachedUser, storage, base_url: baseUrl, offline: true }
      }
      return { logged_in: Boolean(refreshToken), user: cachedUser, storage, base_url: baseUrl, offline: true }
    }
  }

  async function logout(): Promise<{ status: 'ok' }> {
    ensureLoaded()
    const tok = accessToken
    const rt = refreshToken
    try {
      if (tok || rt) {
        const headers: Record<string, string> = {
          'Content-Type': 'application/json',
          'User-Agent': userAgent()
        }
        if (tok) headers.Authorization = `Bearer ${tok}`
        await fetch(`${baseUrl}/api/auth/app/logout`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ refresh_token: rt || '' })
        })
      }
    } catch {
      /* best-effort remote revoke */
    } finally {
      clearSession()
    }
    return { status: 'ok' }
  }

  async function listWorks(): Promise<
    { status: 'ok'; works: unknown; taxonomy: unknown } | PlatformErrorResult
  > {
    try {
      const [worksRes, taxRes] = await Promise.all([
        authedFetch('/api/works/mine'),
        authedFetch('/api/folio/taxonomy')
      ])
      if (!worksRes.ok) {
        return mapPlatformError(worksRes.status, await safeJson(worksRes))
      }
      const works = await safeJson(worksRes)
      const taxonomy = taxRes.ok ? await safeJson(taxRes) : null
      return { status: 'ok' as const, works, taxonomy }
    } catch (err) {
      return {
        status: 'error' as const,
        code: 'network_error',
        message: err instanceof Error ? err.message : 'Network error.'
      }
    }
  }

  async function getWork(
    workId: string
  ): Promise<{ status: 'ok'; work: unknown } | PlatformErrorResult> {
    try {
      const res = await authedFetch(`/api/works/${encodeURIComponent(workId)}`)
      const data = await safeJson(res)
      if (!res.ok) return mapPlatformError(res.status, data)
      return { status: 'ok' as const, work: data }
    } catch (err) {
      return {
        status: 'error' as const,
        code: 'network_error',
        message: err instanceof Error ? err.message : 'Network error.'
      }
    }
  }

  async function createWork({
    title,
    genre_main,
    language,
    format
  }: {
    title: string
    genre_main?: string
    language?: string
    format?: string
  }): Promise<{ status: 'ok'; work: unknown } | PlatformErrorResult> {
    try {
      const res = await authedFetch('/api/works', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title,
          kind: 'original',
          genre_main: genre_main || 'fiction',
          status: 'ongoing',
          format: format || 'novel',
          language: language || 'en',
          visibility: 'private',
          comments_enabled: true
        })
      })
      const data = await safeJson(res)
      if (!res.ok) return mapPlatformError(res.status, data)
      return { status: 'ok' as const, work: data }
    } catch (err) {
      return {
        status: 'error' as const,
        code: 'network_error',
        message: err instanceof Error ? err.message : 'Network error.'
      }
    }
  }

  function computePublicUrl(proof: PlatformProof | null): string | null {
    return proof?.link_active && typeof proof?.public_id === 'string' && proof.public_id
      ? `${baseUrl}/p/${proof.public_id}`
      : null
  }

  async function listProofs(): Promise<
    { status: 'ok'; proofs: unknown[]; pool: unknown; handle: string } | PlatformErrorResult
  > {
    try {
      const res = await authedFetch('/api/proofs')
      const data = (await safeJson(res)) as {
        proofs?: unknown
        pool?: unknown
        handle?: unknown
      } | null
      if (!res.ok) return mapPlatformError(res.status, data)
      return {
        status: 'ok' as const,
        proofs: Array.isArray(data?.proofs) ? data.proofs : [],
        pool: data?.pool ?? null,
        handle: typeof data?.handle === 'string' ? data.handle : ''
      }
    } catch (err) {
      return {
        status: 'error' as const,
        code: 'network_error',
        message: err instanceof Error ? err.message : 'Network error.'
      }
    }
  }

  async function updateProof({
    proof_id,
    link_active,
    on_profile
  }: {
    proof_id: string
    link_active?: boolean
    on_profile?: boolean
  }): Promise<
    { status: 'ok'; proof: PlatformProof | null; public_url: string | null } | PlatformErrorResult
  > {
    try {
      const res = await authedFetch(`/api/proofs/${encodeURIComponent(proof_id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...(typeof link_active === 'boolean' ? { link_active } : {}),
          ...(typeof on_profile === 'boolean' ? { on_profile } : {})
        })
      })
      const data = (await safeJson(res)) as { proof?: PlatformProof | null } | null
      if (!res.ok) return mapPlatformError(res.status, data)
      const proof = data?.proof ?? null
      return {
        status: 'ok' as const,
        proof,
        public_url: computePublicUrl(proof)
      }
    } catch (err) {
      return {
        status: 'error' as const,
        code: 'network_error',
        message: err instanceof Error ? err.message : 'Network error.'
      }
    }
  }

  async function deleteProof(proofId: string): Promise<{ status: 'ok' } | PlatformErrorResult> {
    try {
      const res = await authedFetch(`/api/proofs/${encodeURIComponent(proofId)}`, {
        method: 'DELETE'
      })
      if (res.status === 204 || res.status === 200) {
        return { status: 'ok' as const }
      }
      return mapPlatformError(res.status, await safeJson(res))
    } catch (err) {
      return {
        status: 'error' as const,
        code: 'network_error',
        message: err instanceof Error ? err.message : 'Network error.'
      }
    }
  }

  async function uploadFlptmBuffer(
    buf: Buffer,
    filename = 'export.flptm'
  ): Promise<
    | {
        status: 'ok'
        proof: PlatformProof | null
        already_uploaded: boolean
        url: string | null
      }
    | PlatformErrorResult
  > {
    try {
      const mp = buildMultipartFile({
        fieldName: 'file',
        filename,
        contentType: 'application/octet-stream',
        data: buf
      })
      const res = await authedFetch('/api/proofs', {
        method: 'POST',
        headers: { 'Content-Type': mp.contentType },
        body: new Uint8Array(mp.body)
      })
      const data = (await safeJson(res)) as { proof?: PlatformProof } | null
      if (res.status === 201 || (res.status === 409 && data?.proof)) {
        const proof = data?.proof ?? null
        const proofId = proof?.id
        return {
          status: 'ok' as const,
          proof,
          already_uploaded: res.status === 409,
          url: proofId ? `${baseUrl}/dashboard/proofs/${proofId}` : null
        }
      }
      return mapPlatformError(res.status, data)
    } catch (err) {
      return {
        status: 'error' as const,
        code: 'network_error',
        message: err instanceof Error ? err.message : 'Network error.'
      }
    }
  }

  async function publishFlptm({
    project_path,
    chapter_ids,
    mode,
    filename,
    link_active,
    on_profile,
    replace_proof_id
  }: {
    project_path: string
    chapter_ids?: Array<string | number> | null
    mode?: string
    filename?: string
    link_active?: boolean
    on_profile?: boolean
    replace_proof_id?: string | null
  }): Promise<
    | {
        status: 'ok'
        proof: PlatformProof | null
        already_uploaded: boolean
        replaced: boolean
        url: string | null
        public_url: string | null
        share_warning?: string
        replace_warning?: string
      }
    | PlatformErrorResult
  > {
    const destPath = join(os.tmpdir(), `fn-pub-${crypto.randomUUID()}.flptm`)
    let buf: Buffer
    try {
      await backendPost('/api/project/pentimento/export-flptm', {
        project_path,
        dest_path: destPath,
        chapter_id: null,
        chapter_ids: chapter_ids || null,
        mode: mode || 'replay',
        format: 'flptm'
      })
      buf = await fs.promises.readFile(destPath)
    } catch (err) {
      return {
        status: 'error' as const,
        code: 'export_failed',
        message: err instanceof Error ? err.message : 'Failed to export .flptm proof.'
      }
    } finally {
      try {
        await fs.promises.unlink(destPath)
      } catch {
        /* ignore */
      }
    }
    const up = await uploadFlptmBuffer(buf, filename || 'replay.flptm')
    if (up.status !== 'ok') {
      return up
    }

    let proof = up.proof
    const alreadyUploaded = up.already_uploaded
    const url = up.url

    let shareWarning: string | undefined
    if ((typeof link_active === 'boolean' || typeof on_profile === 'boolean') && proof?.id) {
      const upd = await updateProof({ proof_id: proof.id, link_active, on_profile })
      if (upd.status === 'ok') {
        if (upd.proof) {
          proof = upd.proof
        }
      } else {
        shareWarning = upd.message
      }
    }

    const publicUrl = computePublicUrl(proof)

    let replaced = false
    let replaceWarning: string | undefined
    if (replace_proof_id && proof?.id && replace_proof_id !== proof.id) {
      const del = await deleteProof(replace_proof_id)
      if (del.status === 'ok') {
        replaced = true
      } else {
        replaceWarning = del.message
      }
    }

    return {
      status: 'ok' as const,
      proof,
      already_uploaded: alreadyUploaded,
      replaced: Boolean(replaced),
      url,
      public_url: publicUrl,
      ...(shareWarning ? { share_warning: shareWarning } : {}),
      ...(replaceWarning ? { replace_warning: replaceWarning } : {})
    }
  }

  async function publishChapters({
    project_path,
    work_id,
    entries,
    attach_proof,
    flptm_mode,
    filename
  }: {
    project_path: string
    work_id: string
    entries: PublishEntryInput[]
    attach_proof?: boolean
    flptm_mode?: string
    filename?: string
  }): Promise<
    | {
        status: 'ok'
        work_id: string
        work_url: string
        entries: Array<{
          local_id: string | number
          entry_id: string
          created: boolean
          updated_at: string | null
          warning?: string
        }>
        proof: PlatformProof | null
        proof_url: string | null
      }
    | PlatformErrorResult
  > {
    if (!work_id || !Array.isArray(entries) || entries.length === 0) {
      return {
        status: 'error' as const,
        code: 'invalid_request',
        message: 'Work and chapters are required.'
      }
    }

    let proof: PlatformProof | null = null
    let proofUrl: string | null = null
    if (attach_proof) {
      const up = await publishFlptm({
        project_path,
        chapter_ids: entries.map((e) => e.local_id),
        mode: flptm_mode || 'verifiable',
        filename
      })
      if (up.status !== 'ok') {
        return { status: 'error' as const, code: up.code, message: up.message }
      }
      proof = up.proof
      proofUrl = up.url
    }

    const enc = encodeURIComponent
    const results: Array<{
      local_id: string | number
      entry_id: string
      created: boolean
      updated_at: string | null
      warning?: string
    }> = []

    try {
      for (const entry of entries) {
        let savedRes: Response | null = null
        let created = false

        if (entry.entry_id) {
          const patchRes = await authedFetch(
            `/api/works/${enc(work_id)}/entries/${enc(entry.entry_id)}`,
            {
              method: 'PATCH',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ title: entry.title, body: entry.body })
            }
          )
          if (patchRes.status !== 404) {
            savedRes = patchRes
          }
        }

        if (!savedRes) {
          created = true
          savedRes = await authedFetch(`/api/works/${enc(work_id)}/entries`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ title: entry.title, section: 'main', body: entry.body })
          })
        }

        const savedData = (await safeJson(savedRes)) as { id?: string; updated_at?: string } | null
        if (!savedRes.ok || typeof savedData?.id !== 'string') {
          return mapPlatformError(savedRes.status, savedData)
        }

        let warning: string | undefined
        if (proof?.id) {
          const chapterKey = pickChapterKey(
            proof.chapters,
            entry.title,
            entry.local_id,
            entries.length
          )
          try {
            const attachRes = await authedFetch(
              `/api/works/${enc(work_id)}/entries/${enc(savedData.id)}/proofs`,
              {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ proof_id: proof.id, chapter_key: chapterKey })
              }
            )
            if (!attachRes.ok) {
              const errData = await safeJson(attachRes)
              warning = mapPlatformError(attachRes.status, errData, 'Failed to attach proof.').message
            }
          } catch (err) {
            warning = err instanceof Error ? err.message : 'Failed to attach proof.'
          }
        }

        results.push({
          local_id: entry.local_id,
          entry_id: savedData.id,
          created,
          updated_at: typeof savedData.updated_at === 'string' ? savedData.updated_at : null,
          ...(warning ? { warning } : {})
        })
      }

      return {
        status: 'ok' as const,
        work_id,
        work_url: `${baseUrl}/dashboard/works/${work_id}`,
        entries: results,
        proof,
        proof_url: proofUrl
      }
    } catch (err) {
      return {
        status: 'error' as const,
        code: 'network_error',
        message: err instanceof Error ? err.message : 'Network error.'
      }
    }
  }

  async function listReviewProjects(): Promise<
    { status: 'ok'; projects: PlatformReviewProject[] } | PlatformErrorResult
  > {
    try {
      const res = await authedFetch('/api/projects')
      const data = await safeJson(res)
      if (!res.ok) return mapPlatformError(res.status, data)
      const rawList = Array.isArray(data)
        ? data
        : data && typeof data === 'object' && Array.isArray((data as { projects?: unknown }).projects)
          ? (data as { projects: unknown[] }).projects
          : []
      const projects = rawList.filter(
        (p): p is PlatformReviewProject =>
          Boolean(p && typeof p === 'object' && typeof (p as { id?: unknown }).id === 'string')
      )
      return { status: 'ok' as const, projects }
    } catch (err) {
      return {
        status: 'error' as const,
        code: 'network_error',
        message: err instanceof Error ? err.message : 'Network error.'
      }
    }
  }

  async function sendReviewToPlatform({
    project_path,
    filename,
    scope,
    create_link,
    link_options
  }: {
    project_path: string
    filename?: string
    scope?: PlatformReviewSendScope
    create_link?: boolean
    link_options?: PlatformReviewLinkOptions
  }): Promise<
    | {
        status: 'ok'
        project_id: string
        version: number
        dashboard_url: string
        feedback_url: string
        link_url?: string
        link_expires_at?: string
        link_warning?: string
      }
    | PlatformErrorResult
  > {
    if (!project_path) {
      return {
        status: 'error' as const,
        code: 'invalid_request',
        message: 'Project path is required.'
      }
    }

    const tmpZip = join(os.tmpdir(), `fn-review-${crypto.randomUUID()}.flnote`)
    let buf: Buffer
    try {
      await backendPost('/api/project/export-flnote', {
        project_path,
        dest_path: tmpZip
      })
      buf = await fs.promises.readFile(tmpZip)
    } catch (err) {
      return {
        status: 'error' as const,
        code: 'export_failed',
        message: err instanceof Error ? err.message : 'Failed to package .flnote project.'
      }
    } finally {
      try {
        await fs.promises.unlink(tmpZip)
      } catch {
        /* ignore */
      }
    }

    try {
      const mp = buildMultipartFile({
        fieldName: 'file',
        filename: filename || 'project.flnote',
        contentType: 'application/zip',
        data: buf
      })
      const upRes = await authedFetch('/api/projects', {
        method: 'POST',
        headers: { 'Content-Type': mp.contentType },
        body: new Uint8Array(mp.body)
      })
      const upData = (await safeJson(upRes)) as { upload_id?: unknown } | null
      if (!upRes.ok || typeof upData?.upload_id !== 'string' || !upData.upload_id) {
        return mapPlatformError(upRes.status, upData, 'Failed to upload project for review.')
      }

      const finPayload: Record<string, unknown> = {
        scope: {
          manuscript: true,
          entities: Boolean(scope?.entities),
          with_secrets: Boolean(scope?.entities && scope?.with_secrets),
          plot: Boolean(scope?.plot),
          ...(Array.isArray(scope?.chapter_ids) ? { chapter_ids: scope.chapter_ids } : {})
        }
      }
      const finRes = await authedFetch(
        `/api/projects/upload/${encodeURIComponent(upData.upload_id)}/finalize`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(finPayload)
        }
      )
      const finData = (await safeJson(finRes)) as {
        id?: unknown
        project_id?: unknown
        version?: unknown
      } | null
      const projectId =
        typeof finData?.id === 'string' && finData.id
          ? finData.id
          : typeof finData?.project_id === 'string'
            ? finData.project_id
            : ''
      if (!finRes.ok || !projectId) {
        return mapPlatformError(finRes.status, finData, 'Failed to finalize review project.')
      }

      const version = typeof finData?.version === 'number' ? finData.version : 1
      let linkUrl: string | undefined
      let linkExpiresAt: string | undefined
      let linkWarning: string | undefined

      if (create_link) {
        try {
          const linkBody: Record<string, unknown> = {
            expiry_days: link_options?.expiry_days ?? 30
          }
          if (link_options?.reviewer_label?.trim()) {
            linkBody.reviewer_label = link_options.reviewer_label.trim()
          }
          if (link_options?.reviewer_handle?.trim()) {
            linkBody.reviewer_handle = link_options.reviewer_handle.trim()
          }
          if (typeof link_options?.locked === 'boolean') {
            linkBody.locked = link_options.locked
          }
          if (Array.isArray(link_options?.chapter_ids)) {
            linkBody.chapter_ids = link_options.chapter_ids
          }
          const linkRes = await authedFetch(
            `/api/projects/${encodeURIComponent(projectId)}/links`,
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(linkBody)
            }
          )
          const linkData = (await safeJson(linkRes)) as {
            url?: unknown
            expires_at?: unknown
          } | null
          if (linkRes.ok && typeof linkData?.url === 'string' && linkData.url) {
            linkUrl = linkData.url.startsWith('http') ? linkData.url : `${baseUrl}${linkData.url}`
            if (typeof linkData.expires_at === 'string') {
              linkExpiresAt = linkData.expires_at
            }
          } else {
            linkWarning = mapPlatformError(
              linkRes.status,
              linkData,
              'Project uploaded, but the review link could not be created.'
            ).message
          }
        } catch (err) {
          linkWarning =
            err instanceof Error
              ? err.message
              : 'Project uploaded, but the review link could not be created.'
        }
      }

      return {
        status: 'ok' as const,
        project_id: projectId,
        version,
        dashboard_url: `${baseUrl}/dashboard`,
        feedback_url: `${baseUrl}/dashboard/projects/${encodeURIComponent(projectId)}/feedback`,
        ...(linkUrl ? { link_url: linkUrl } : {}),
        ...(linkExpiresAt ? { link_expires_at: linkExpiresAt } : {}),
        ...(linkWarning ? { link_warning: linkWarning } : {})
      }
    } catch (err) {
      return {
        status: 'error' as const,
        code: 'network_error',
        message: err instanceof Error ? err.message : 'Network error.'
      }
    }
  }

  async function pullPlatformFeedback({
    project_path,
    desktop_id,
    platform_project_id
  }: {
    project_path: string
    desktop_id?: string
    platform_project_id?: string
  }): Promise<
    | {
        status: 'ok'
        unpublished: boolean
        version: number | null
        platform_project_id: string
        feedback_url: string
        results: unknown[]
      }
    | PlatformErrorResult
  > {
    const listed = await listReviewProjects()
    if (listed.status !== 'ok') {
      return listed
    }
    const matched = listed.projects.find((p) => {
      if (platform_project_id && p.id === platform_project_id) return true
      if (desktop_id && p.desktop_id && p.desktop_id === desktop_id) return true
      return false
    })
    if (!matched) {
      return {
        status: 'error' as const,
        code: 'not_uploaded',
        message: 'This project has not been uploaded to app.fleshnote.org for review yet.'
      }
    }

    const feedbackUrl = `${baseUrl}/dashboard/projects/${encodeURIComponent(matched.id)}/feedback`
    const version = typeof matched.version === 'number' ? matched.version : null
    if (!matched.notes_published_at) {
      return {
        status: 'ok' as const,
        unpublished: true,
        version,
        platform_project_id: matched.id,
        feedback_url: feedbackUrl,
        results: []
      }
    }

    try {
      const res = await authedFetch(
        `/api/projects/${encodeURIComponent(matched.id)}/feedback/export`
      )
      const data = await safeJson(res)
      if (!res.ok || !data || typeof data !== 'object') {
        return mapPlatformError(res.status, data, 'Failed to download online feedback.')
      }
      const imported = (await backendPost('/api/review/import-payload', {
        project_path,
        payload: data,
        source: 'app.fleshnote.org'
      })) as { results?: unknown[] } | null
      return {
        status: 'ok' as const,
        unpublished: false,
        version,
        platform_project_id: matched.id,
        feedback_url: feedbackUrl,
        results: Array.isArray(imported?.results) ? imported.results : []
      }
    } catch (err) {
      return {
        status: 'error' as const,
        code: 'network_error',
        message: err instanceof Error ? err.message : 'Network error.'
      }
    }
  }

  return {
    get baseUrl() {
      return baseUrl
    },
    getStatus,
    login,
    cancelLogin,
    logout,
    listWorks,
    getWork,
    createWork,
    listProofs,
    updateProof,
    deleteProof,
    uploadFlptmBuffer,
    publishFlptm,
    publishChapters,
    listReviewProjects,
    sendReviewToPlatform,
    pullPlatformFeedback
  }
}
