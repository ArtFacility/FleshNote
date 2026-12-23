/* eslint-disable @typescript-eslint/no-explicit-any -- values crossing the IPC boundary are untyped, as in the preload (window.api: unknown) */
// The translator build's backend (vite.translator.config.mjs puts this in place of
// src/web/backend.ts). There is no server: answers come from replay.json, recorded once from the
// real backend on the Tutorial project. Every visitor gets their own copy; what they change is
// kept in memory for the visit and gone on reload.
//
// Recording: `npm run dev:translator:record` runs this build against a local backend
// (web_main.py on :8100). Every answer is kept, and the overlay's "Save recording" button
// downloads them as replay.json for src/translator/.
import * as real from '../web/backend'
import recorded from './replay.json'

export const RECORD = import.meta.env.VITE_TRANSLATOR_RECORD === '1'

type Entry = { path: string; body: any; response: any }

const norm = (path: string): string => path.replace(/^\//, '')
const sig = (path: string, body: any): string => norm(path) + ' ' + JSON.stringify(body ?? null)

// ── Recording ─────────────────────────────────────────────────────────────────

const taken: Entry[] = []
const takenSig = new Set<string>()

function keep(path: string, body: any, response: any): any {
  const s = sig(path, body)
  if (!takenSig.has(s)) {
    takenSig.add(s)
    taken.push({ path: norm(path), body: body ?? null, response })
  }
  return response
}

/** What was recorded so far, for replay.json. */
export const recording = (): Entry[] => taken

// ── Replay ────────────────────────────────────────────────────────────────────

const exact = new Map<string, any>()
const byPath = new Map<string, any>()
for (const e of (recorded as unknown as Entry[]) || []) {
  // the first answer wins: the tour reads everything before it changes anything
  if (!exact.has(sig(e.path, e.body))) exact.set(sig(e.path, e.body), e.response)
  if (!byPath.has(norm(e.path))) byPath.set(norm(e.path), e.response)
}

const clone = (v: any): any => (v === undefined ? v : JSON.parse(JSON.stringify(v)))

function replay(path: string, body: any): any {
  const s = sig(path, body)
  if (exact.has(s)) return clone(exact.get(s))
  const p = norm(path)
  if (byPath.has(p)) return clone(byPath.get(p))
  // never recorded: answered as done, and the screen keeps what it shows
  console.info('[translator] no recorded answer for', p)
  return { success: true, status: 'ok' }
}

const later = <T>(v: T): Promise<T> => new Promise((r) => setTimeout(() => r(v), 30))

// ── The same exports as src/web/backend.ts ───────────────────────────────────

export const apiUrl = real.apiUrl
export const setClosing = real.setClosing

export async function backendPost(path: string, body: object): Promise<any> {
  if (RECORD) return keep(path, body, await real.backendPost(path, body))
  return later(replay(path, body))
}

export async function backendGet(path: string): Promise<any> {
  if (RECORD) return keep(path, null, await real.backendGet(path))
  return later(replay(path, null))
}

// Files: nothing leaves the browser. A picked file gets a stand-in path, and downloads are skipped.
export async function upload(file: File): Promise<string> {
  if (RECORD) return real.upload(file)
  return `translator:/${file.name}`
}

export const fileUrl = (path: string, dl = false): string =>
  RECORD ? real.fileUrl(path, dl) : 'data:,'

export function download(path: string): void {
  if (RECORD) real.download(path)
}

export function pendingPath(file: File): string {
  return RECORD ? real.pendingPath(file) : `translator:/${file.name}`
}

export const resolvePaths = (value: any): Promise<any> =>
  RECORD ? real.resolvePaths(value) : Promise.resolve(value)
