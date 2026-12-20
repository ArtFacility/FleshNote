/**
 * Zero-dependency reader, verifier, & frame reconstructor for .flptm v1 replay files.
 * Uses Web standard DecompressionStream('gzip') and Web Crypto SHA-256 so it works
 * across Electron, browsers, and Node 18+ without extra packages.
 */

import { diffParagraphs, inlineChange } from './proseDiff.js'
import { resolveFocusMeta } from './focusModeMeta.js'
import {
  applyKamikazeReplay,
  applyPasteReplay,
  buildWpmCadence,
  computeFindReplaceHighlights,
  formatReplaySnapshotLabel,
  insCharFinalPositions,
  wordIndexArray,
} from './pentimentoReplay.js'

export const FLPTM_MAGIC = new Uint8Array([0x46, 0x4c, 0x50, 0x54, 0x4d, 0x01]) // "FLPTM\x01"
export const FLPTM_FORMAT_VERSION = 1

const OP_TYPES = ['insert', 'delete', 'paste', 'pause', 'merge', 'restore', 'find_replace']
const countWords = (s) => { const str = (s || '').trim(); return str ? str.split(/\s+/).filter(Boolean).length : 0 }

function toUint8(input) {
  if (input instanceof Uint8Array) return input
  if (input instanceof ArrayBuffer) return new Uint8Array(input)
  if (ArrayBuffer.isView(input)) {
    return new Uint8Array(input.buffer, input.byteOffset, input.byteLength)
  }
  throw new TypeError('Expected ArrayBuffer or TypedArray for .flptm input')
}

export function hasFlptmMagic(bytes) {
  const u8 = toUint8(bytes)
  if (u8.length < FLPTM_MAGIC.length) return false
  for (let i = 0; i < FLPTM_MAGIC.length; i++) {
    if (u8[i] !== FLPTM_MAGIC[i]) return false
  }
  return true
}

export function isGzipBytes(bytes) {
  const u8 = toUint8(bytes)
  return u8.length >= 2 && u8[0] === 0x1f && u8[1] === 0x8b
}

export function isFlptmBytes(bytes) {
  const u8 = toUint8(bytes)
  return hasFlptmMagic(u8) || isGzipBytes(u8)
}

export async function decodeFlptm(bufferOrUint8) {
  const u8 = toUint8(bufferOrUint8)
  let gz
  if (hasFlptmMagic(u8)) {
    gz = u8.subarray(FLPTM_MAGIC.length)
  } else if (isGzipBytes(u8)) {
    gz = u8
  } else {
    throw new Error('Not a valid .flptm file (invalid header)')
  }

  if (typeof DecompressionStream !== 'function') {
    throw new Error('DecompressionStream is not available in this runtime')
  }

  const stream = new Blob([gz]).stream().pipeThrough(new DecompressionStream('gzip'))
  const jsonText = await new Response(stream).text()
  const data = JSON.parse(jsonText)

  if (!data || typeof data !== 'object' || data.v !== FLPTM_FORMAT_VERSION) {
    throw new Error(`Unsupported .flptm format version: ${data?.v}`)
  }
  if (!Array.isArray(data.chapters)) {
    throw new Error('Malformed .flptm file: missing chapters')
  }
  return data
}

export function applyFlptmDelta(prevParas, delta) {
  const src = Array.isArray(prevParas) ? prevParas : []
  const out = []
  let idx = 0
  for (const e of delta || []) {
    const op = e[0]
    if (op === '=') {
      const n = e[1] | 0
      for (let k = 0; k < n; k++) out.push(src[idx++])
    } else if (op === '-') {
      idx += e[1] | 0
    } else if (op === '+') {
      out.push(e[1])
    } else if (op === '~') {
      const a = src[idx++] || ''
      const p = e[1] | 0
      const s = e[2] | 0
      const mid = e[3] || ''
      const tail = s ? a.slice(a.length - s) : ''
      out.push(a.slice(0, p) + mid + tail)
    } else {
      throw new Error(`Unknown .flptm delta op: ${String(op)}`)
    }
  }
  return out
}

export function reconstructFlptmFrames(chapter) {
  const frames = chapter?.frames || []
  const expanded = []
  for (let i = 0; i < frames.length; i++) {
    const fr = frames[i]
    let paras
    if (Array.isArray(fr.b)) {
      paras = [...fr.b]
    } else {
      const parentIdx = typeof fr.p === 'number' ? fr.p : i - 1
      const base = parentIdx >= 0 && parentIdx < expanded.length ? expanded[parentIdx].paras : []
      paras = applyFlptmDelta(base, fr.d || [])
    }
    expanded.push({
      index: i,
      kind: fr.k || 'session',
      sessionAlias: fr.s || null,
      deviceAlias: fr.dev || null,
      label: fr.l || null,
      parent: typeof fr.p === 'number' ? fr.p : i - 1,
      blocks: fr.m || null,
      pastedLines: fr.pf || null,
      paras,
    })
  }
  return expanded
}

export function unpackWpmTrace(packed) {
  if (!Array.isArray(packed) || packed.length < 3) return []
  const out = []
  let prevP = 0
  let prevW = 0
  for (let i = 0; i <= packed.length - 3; i += 3) {
    const dp = packed[i] | 0
    const dw = packed[i + 1] | 0
    const wpm = packed[i + 2] | 0
    const p = prevP + dp
    const w = dp === 0 ? prevW + dw : dw
    out.push([p, w, wpm])
    prevP = p
    prevW = w
  }
  return out
}

function fmtUtcMs(ms) {
  const d = new Date(ms)
  const pad = (n, w = 2) => String(n).padStart(w, '0')
  return (
    `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T` +
    `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}.` +
    `${pad(d.getUTCMilliseconds(), 3)}Z`
  )
}

function tryParseUtcMs(ts) {
  if (typeof ts !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d+Z$/.test(ts)) return null
  const ms = Date.parse(ts)
  if (Number.isNaN(ms)) return null
  return fmtUtcMs(ms) === ts ? ms : null
}

async function sha256Hex(str) {
  const bytes = new TextEncoder().encode(str)
  const buf = await globalThis.crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('')
}

export async function verifyFlptmPayload(payload) {
  const mode = payload?.mode
  if (mode === 'censored_verifiable') {
    const hex64 = /^[0-9a-f]{64}$/
    let verifiedSessions = 0
    let totalSealedSessions = 0
    let anchoredReceipts = 0
    let totalReceipts = 0
    const issues = []

    for (const ch of payload.chapters || []) {
      const proof = ch?.proof
      if (!proof || typeof proof !== 'object' || !Array.isArray(proof.receipts)) {
        issues.push(`Chapter ${ch.id}: missing proof receipts`)
        continue
      }
      const sessions = ch.sessions || []
      const sessById = {}
      for (const s of sessions) {
        if (s?.id) sessById[s.id] = s
      }
      for (const s of sessions) {
        if (!s?.h) continue
        totalSealedSessions++
        if (typeof s.h !== 'string' || !hex64.test(s.h)) {
          issues.push(`Chapter ${ch.id} session ${s.id}: invalid session hash format`)
          continue
        }
        if (s.ph != null && (typeof s.ph !== 'string' || !hex64.test(s.ph))) {
          issues.push(`Chapter ${ch.id} session ${s.id}: invalid previous hash format`)
          continue
        }
        verifiedSessions++
      }
      for (const r of proof.receipts) {
        if (!r || typeof r !== 'object') {
          issues.push(`Chapter ${ch.id}: malformed receipt entry`)
          continue
        }
        totalReceipts++
        if (r.status === 'anchored') anchoredReceipts++
        const refS = sessById[r.s]
        if (!refS) continue
        if (refS.h && r.hash !== refS.h) {
          issues.push(`Chapter ${ch.id} receipt for ${r.s}: hash mismatch`)
        }
        if (r.prev && refS.ph && r.prev !== refS.ph) {
          issues.push(`Chapter ${ch.id} receipt for ${r.s}: prev hash mismatch`)
        }
      }
    }

    return {
      ok: issues.length === 0,
      verifiable: true,
      proofKind: 'receipts_only',
      verifiedSessions,
      totalSealedSessions,
      anchoredReceipts,
      totalReceipts,
      issues,
    }
  }

  if (mode !== 'verifiable') {
    return {
      ok: false,
      verifiable: false,
      verifiedSessions: 0,
      totalSealedSessions: 0,
      anchoredReceipts: 0,
      issues: [`Payload mode is '${mode || 'unknown'}', not 'verifiable'`],
    }
  }
  if (!globalThis.crypto?.subtle) {
    return {
      ok: false,
      verifiable: true,
      verifiedSessions: 0,
      totalSealedSessions: 0,
      anchoredReceipts: 0,
      issues: ['Web Crypto subtle.digest is unavailable'],
    }
  }

  let verifiedSessions = 0
  let totalSealedSessions = 0
  let anchoredReceipts = 0
  const issues = []

  for (const ch of payload.chapters || []) {
    const opsMap = ch?.proof?.ops || {}
    for (const r of ch?.proof?.receipts || []) {
      if (r?.status === 'anchored') anchoredReceipts++
    }
    for (const s of ch.sessions || []) {
      if (!s.h) continue
      totalSealedSessions++
      const bundle = opsMap[s.id]
      if (!bundle) {
        issues.push(`Chapter ${ch.id} session ${s.id}: missing proof ops`)
        continue
      }
      let curMs = typeof bundle.t0_ms === 'number' ? bundle.t0_ms : null
      let chainInput = s.ph || ''
      for (const r of bundle.rows || []) {
        const tSlot = r[0]
        let ts
        if (typeof tSlot === 'number' && curMs !== null) {
          curMs += tSlot
          ts = fmtUtcMs(curMs)
        } else {
          ts = String(tSlot)
          const parsed = tryParseUtcMs(ts)
          if (parsed !== null) curMs = parsed
        }
        const opType = typeof r[1] === 'number' ? (OP_TYPES[r[1]] || String(r[1])) : String(r[1])
        const para = r[2] ?? 0
        const off = r[3] ?? 0
        const len = r[4] ?? 0
        const text = r[5] ?? ''
        chainInput += `${opType}|${para}|${off}|${len}|${text}|${ts}`
      }
      const expected = await sha256Hex(chainInput)
      if (expected !== s.h) {
        issues.push(`Chapter ${ch.id} session ${s.id}: chain hash mismatch`)
      } else {
        verifiedSessions++
      }
    }
  }

  return {
    ok: issues.length === 0,
    verifiable: true,
    proofKind: 'full',
    verifiedSessions,
    totalSealedSessions,
    anchoredReceipts,
    issues,
  }
}

export function buildFlptmReplaySteps(payload, chapterIndex = 0, t = null) {
  const tr = (key, fallback, vars) => {
    if (typeof t === 'function') return t(key, fallback, vars)
    if (!vars) return fallback
    return fallback.replace(/\{\{(\w+)\}\}/g, (_, k) => String(vars[k] ?? ''))
  }
  const devices = payload?.devices || {}
  const chapter = payload?.chapters?.[chapterIndex] || null
  if (!chapter) return { steps: [], chapter: null, devices }

  const expanded = reconstructFlptmFrames(chapter)
  if (!expanded.length) return { steps: [], chapter, devices }

  const sessions = chapter.sessions || []
  const sessById = new Map(sessions.map(s => [s.id, s]))

  const deviceOf = (alias) => {
    if (!alias) return null
    const info = devices[alias]
    if (!info) return { kind: 'desktop', name: alias }
    const base = info.kind === 'mobile'
      ? tr('pentimento.devicePhone', 'Phone')
      : tr('pentimento.deviceDesktop', 'Desktop')
    const name = info.ordinal > 1 ? `${base} ${info.ordinal}` : base
    return { kind: info.kind || 'desktop', name }
  }

  const isStartFrame = (fr, next) =>
    fr?.kind !== 'live' && fr?.kind !== 'mid' && next && next.kind !== 'live' && fr.sessionAlias && fr.sessionAlias === next.sessionAlias

  const tallyFor = (sess, blockIdx) => {
    const raw = sess?.src?.[String(blockIdx)]
    if (!Array.isArray(raw)) return null
    return { h: raw[0] || 0, p: raw[1] || 0, m: raw[2] || 0 }
  }

  const steps = []
  let lastDev = null
  const sessionStep = (label, devAlias, extra = {}) => {
    const device = deviceOf(devAlias)
    steps.push({
      type: 'session',
      label,
      deviceId: devAlias || null,
      device,
      deviceChanged: !!devAlias && !!lastDev && devAlias !== lastDev,
      ...extra,
    })
    if (devAlias) lastDev = devAlias
  }

  const f0 = expanded[0]
  const s0 = f0.sessionAlias ? sessById.get(f0.sessionAlias) : null
  const f0IsStart = isStartFrame(f0, expanded[1])
  const f0Label = formatReplaySnapshotLabel({
    kind: f0.kind,
    label: f0.label,
    session_num: s0?.n,
    isMerge: f0.kind === 'merge' || s0?.ev?.kind === 'merge',
    isLive: f0.kind === 'live',
    session_id: f0.sessionAlias,
  }, 1, f0IsStart, t)
  const f0Focus = !f0IsStart && s0?.fm
    ? resolveFocusMeta({ focus_mode: s0.fm, focus_category: s0.fc, focus_goal: s0.fg, focus_completed: s0.ok }, t)
    : null
  sessionStep(f0Label, f0.deviceAlias, { focus: f0Focus })
  steps.push({ type: 'set', paras: [...f0.paras] })
  let currentParas = [...f0.paras]
  let activeSessionAlias = (!f0IsStart && f0.kind === 'mid' && f0.sessionAlias) ? f0.sessionAlias : null
  const emittedPasteBannerForSession = new Set()

  for (let i = 1; i < expanded.length; i++) {
    const fr = expanded[i]
    const sess = fr.sessionAlias ? sessById.get(fr.sessionAlias) : null
    const isStart = isStartFrame(fr, expanded[i + 1])
    const isRestore = fr.kind === 'restore' || (!isStart && sess?.ev?.kind === 'restore')
    const isFindReplace = fr.kind === 'find_replace' || (!isStart && sess?.ev?.kind === 'find_replace')
    const isMerge = fr.kind === 'merge' || (!isStart && sess?.ev?.kind === 'merge')

    if (isRestore) {
      activeSessionAlias = null
      const fromTime = sess?.ev?.from_time
      const notice = fromTime
        ? tr('pentimento.restoreNotice', 'Restored the version from {{date}}', {
            date: new Date(fromTime).toLocaleString(undefined, {
              year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
            }),
          })
        : null
      sessionStep(tr('pentimento.restoreStep', 'History recovery'), fr.deviceAlias, { restore: true, notice })
      steps.push({ type: 'set', paras: [...fr.paras] })
      currentParas = [...fr.paras]
      continue
    }

    if (isFindReplace) {
      activeSessionAlias = null
      if (fr.parent >= 0 && fr.parent !== i - 1) {
        const parentParas = expanded[fr.parent]?.paras || []
        if (parentParas.join('\n') !== currentParas.join('\n')) {
          sessionStep(tr('pentimento.branchSwitch', 'From an earlier version'), fr.deviceAlias, { branch: true })
          steps.push({ type: 'set', paras: [...parentParas] })
          currentParas = [...parentParas]
        }
      }
      const meta = sess?.ev || {}
      const { beforeHighlights, afterHighlights } = computeFindReplaceHighlights(currentParas, fr.paras, meta)
      const frTitle = meta.undone
        ? tr('pentimento.findReplaceUndoneStep', 'Find & replace undone')
        : meta.origin === 'entity_rename'
          ? tr('pentimento.entityRenameStep', 'Entity renamed')
          : tr('pentimento.findReplaceStep', 'Find & replaced')
      const countSuffix = meta.count > 0 ? ` (${meta.count})` : ''
      const notice = meta.query ? `"${meta.query}" → "${meta.replacement ?? ''}"${countSuffix}` : null
      sessionStep(frTitle, fr.deviceAlias, { findReplace: true, notice, meta })
      steps.push({
        type: 'find_replace_glow',
        phase: 'before',
        paras: [...currentParas],
        highlights: beforeHighlights,
        banner: notice ? `${frTitle} · ${notice}` : frTitle,
        meta,
      })
      steps.push({
        type: 'find_replace_glow',
        phase: 'after',
        paras: [...fr.paras],
        highlights: afterHighlights,
        banner: notice ? `${frTitle} · ${notice}` : frTitle,
        meta,
      })
      currentParas = [...fr.paras]
      continue
    }

    const kamiOps = []
    if (!isStart && sess?.fm === 'kamikaze' && Array.isArray(sess.kb)) {
      sess.kb.forEach((entry, kIdx) => {
        if (kIdx > 0) kamiOps.push({ op_type: 'insert', source: 'human', text_content: '' })
        const [para, text, off] = entry
        const op = {
          op_type: 'delete',
          source: 'machine',
          para_index: para,
          text_content: text,
        }
        if (typeof off === 'number' && off >= 0) op.char_offset = off
        kamiOps.push(op)
      })
    }

    if (!fr.sessionAlias && !isMerge && currentParas.join('\n') === fr.paras.join('\n')) {
      continue
    }
    if (fr.kind === 'live' && kamiOps.length === 0 && currentParas.join('\n') === fr.paras.join('\n')) {
      continue
    }

    if (fr.parent >= 0 && fr.parent !== i - 1) {
      const parentParas = expanded[fr.parent]?.paras || []
      if (parentParas.join('\n') !== currentParas.join('\n')) {
        activeSessionAlias = null
        sessionStep(tr('pentimento.branchSwitch', 'From an earlier version'), fr.deviceAlias, { branch: true })
        steps.push({ type: 'set', paras: [...parentParas] })
        currentParas = [...parentParas]
      }
    }

    const chunks = diffParagraphs(currentParas.join('\n'), fr.paras.join('\n'))
    let txSteps = []
    const nextParas = []
    const lineToBlock = fr.blocks?.b || []
    const lineWordBase = fr.blocks?.w || []
    let idx = 0
    for (const ch of chunks) {
      if (ch.type === 'same') { nextParas.push(ch.text); idx++ }
      else if (ch.type === 'mod') {
        const { edits, addedText, removedText } = inlineChange(ch.before, ch.after)
        const blk = lineToBlock[idx] ?? idx
        txSteps.push({ type: 'edit', kind: 'mod', index: idx, edits, deletedWords: countWords(removedText), _added: addedText, _before: ch.before, _tally: tallyFor(sess, blk) })
        nextParas.push(ch.after); idx++
      } else if (ch.type === 'add') {
        const { edits, addedText } = inlineChange('', ch.text)
        const blk = lineToBlock[idx] ?? idx
        txSteps.push({ type: 'edit', kind: 'add', index: idx, edits, deletedWords: 0, _added: addedText, _tally: tallyFor(sess, blk) })
        nextParas.push(ch.text); idx++
      } else if (ch.type === 'del') {
        const { edits } = inlineChange(ch.text, '')
        txSteps.push({ type: 'edit', kind: 'del', index: idx, edits, deletedWords: countWords(ch.text) })
      }
    }

    let focusMeta = !isStart && sess?.fm
      ? resolveFocusMeta({ focus_mode: sess.fm, focus_category: sess.fc, focus_goal: sess.fg, focus_completed: sess.ok }, t)
      : null
    if (!isStart && fr.kind !== 'mid' && sess?.fm === 'kamikaze' && kamiOps.length > 0) {
      const kami = applyKamikazeReplay(txSteps, kamiOps, currentParas, lineToBlock)
      txSteps = kami.steps
      if (focusMeta) {
        focusMeta = { ...focusMeta, kamikazeDeletedWords: sess.kd || kami.kamikazeDeletedWords }
      }
    }

    let pastedWords = 0
    if (!isStart && Array.isArray(fr.pastedLines) && fr.pastedLines.length > 0) {
      const pasted = applyPasteReplay(txSteps, [], fr.pastedLines)
      txSteps = pasted.steps
      pastedWords = sess?.pd || pasted.pastedWords
      if (fr.sessionAlias && emittedPasteBannerForSession.has(fr.sessionAlias)) {
        for (const st of txSteps) {
          if (st.edits?.length) st.edits = st.edits.filter(e => e.type !== 'paste_banner')
        }
      } else if (fr.sessionAlias && txSteps.some(st => st.edits?.some(e => e.type === 'paste_banner'))) {
        emittedPasteBannerForSession.add(fr.sessionAlias)
      }
    } else if (!isStart && sess?.pd > 0 && !fr.pastedLines) {
      pastedWords = sess.pd
    }

    const isMidContinuation = !isStart && fr.sessionAlias && fr.sessionAlias === activeSessionAlias
    if (!isMidContinuation) {
      const label = formatReplaySnapshotLabel({
        kind: fr.kind,
        label: fr.label,
        session_num: sess?.n,
        isMerge,
        isLive: fr.kind === 'live',
        session_id: fr.sessionAlias,
      }, i + 1, isStart, t)
      sessionStep(label, fr.deviceAlias, { merge: isMerge, focus: focusMeta, pastedWords })
      activeSessionAlias = (!isStart && fr.kind === 'mid' && fr.sessionAlias) ? fr.sessionAlias : null
    }

    // Block-aligned WPM pacing from the session's packed trace
    const wpmTrace = unpackWpmTrace(sess?.w)
    if (wpmTrace.length) {
      const insRefs = []
      const insKeys = []
      const wordIdCache = new Map()
      for (const st of txSteps) {
        const hasRealIns = (st.edits || []).some(e => e.type === 'ins' && !e._transient)
        if (!hasRealIns) continue
        let wordIds = wordIdCache.get(st.index)
        if (!wordIds) {
          wordIds = wordIndexArray(nextParas[st.index] || '')
          wordIdCache.set(st.index, wordIds)
        }
        const finals = insCharFinalPositions(st._before || '', st.edits)
        const blk = lineToBlock[st.index] ?? st.index
        const wBase = lineWordBase[st.index] ?? 0
        let k = 0
        for (const e of st.edits) {
          if (e.type !== 'ins' || e._transient) continue
          insRefs.push(e)
          insKeys.push(`${blk}:${wBase + (wordIds[finals[k++]] ?? 0)}`)
        }
      }
      const cadence = buildWpmCadence(wpmTrace, insKeys, insRefs.length)
      if (cadence) insRefs.forEach((e, k) => { e.delay = cadence[k] })
    }

    for (const st of txSteps) steps.push(st)
    currentParas = nextParas
  }

  return { steps, chapter, devices }
}
