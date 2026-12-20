import { cleanProseWithBlocks, inlineChange } from './proseDiff.js'

const NBSP = / /g
const countWords = (s) => { const t = (s || '').trim(); return t ? t.split(/\s+/).filter(Boolean).length : 0 }

export function escapeRegex(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function alignQueryRanges(before, after, query, replacement) {
  if (!query) return null
  const re = new RegExp(escapeRegex(query), 'gi')
  const matches = []
  let m
  while ((m = re.exec(before)) !== null) {
    matches.push([m.index, m.index + m[0].length])
    if (m[0].length === 0) break
  }
  if (!matches.length) return null

  const repLen = (replacement || '').length
  const gaps = []
  let pos = 0
  for (const [s, e] of matches) {
    gaps.push(before.slice(pos, s))
    pos = e
  }
  gaps.push(before.slice(pos))

  if (!after.startsWith(gaps[0]) || !after.endsWith(gaps[gaps.length - 1])) return null

  const afterSpans = []
  let cursor = gaps[0].length
  for (let i = 1; i < gaps.length; i++) {
    const gap = gaps[i]
    let nextGapIdx
    if (i === gaps.length - 1) {
      nextGapIdx = after.length - gap.length
    } else if (gap.length > 0) {
      const exactAtRep = cursor + repLen
      if (after.slice(exactAtRep, exactAtRep + gap.length) === gap) {
        nextGapIdx = exactAtRep
      } else {
        nextGapIdx = after.indexOf(gap, cursor)
      }
    } else {
      nextGapIdx = cursor + repLen
    }
    if (nextGapIdx < cursor) return null
    if (nextGapIdx > cursor) afterSpans.push([cursor, nextGapIdx])
    cursor = nextGapIdx + gap.length
  }
  if (cursor !== after.length) return null
  return { beforeSpans: matches, afterSpans }
}

export function computeFindReplaceHighlights(beforeParas, afterParas, meta) {
  const beforeHighlights = new Map()
  const afterHighlights = new Map()
  const count = Math.max(beforeParas.length, afterParas.length)
  for (let p = 0; p < count; p++) {
    const b = beforeParas[p] ?? ''
    const a = afterParas[p] ?? ''
    if (b === a) continue

    const aligned = alignQueryRanges(b, a, meta?.query, meta?.replacement)
    if (aligned) {
      if (aligned.beforeSpans.length) beforeHighlights.set(p, aligned.beforeSpans)
      if (aligned.afterSpans.length) afterHighlights.set(p, aligned.afterSpans)
      continue
    }

    let pre = 0
    const minLen = Math.min(b.length, a.length)
    while (pre < minLen && b[pre] === a[pre]) pre++
    let suf = 0
    while (suf < minLen - pre && b[b.length - 1 - suf] === a[a.length - 1 - suf]) suf++
    if (pre < b.length - suf) beforeHighlights.set(p, [[pre, b.length - suf]])
    if (pre < a.length - suf) afterHighlights.set(p, [[pre, a.length - suf]])
  }
  return { beforeHighlights, afterHighlights }
}

// Which earlier frame each replay frame was written from. Devices write in parallel,
// so the chronologically previous frame is often another device's copy: diffing
// against it would show one device "deleting" the other's work. Frames are oldest
// first: { session_id, device_id, prose_hash, isLive }. Returns one index per frame
// (-1 for the first). In order of preference:
//   1. an earlier frame of ANOTHER device with exactly this text (a sync brought it in)
//   2. the session's own start frame
//   3. the latest frame of the session its chain continues from (previous_session_hash)
//   4. the device's own previous frame (the live text belongs to this device)
//   5. the previous frame
export function replayParents(frames, sessions, currentDevice) {
  const byId = new Map((sessions || []).map(s => [s.id, s]))
  const byHash = new Map()
  for (const s of sessions || []) if (s.session_hash) byHash.set(s.session_hash, s)
  const latestBefore = (i, pred) => {
    for (let j = i - 1; j >= 0; j--) if (pred(frames[j], j)) return j
    return -1
  }
  return frames.map((f, i) => {
    if (i === 0) return -1
    const dev = f.isLive ? currentDevice : f.device_id
    if (f.prose_hash) {
      const j = latestBefore(i, g => g.prose_hash === f.prose_hash && g.device_id && g.device_id !== dev)
      if (j >= 0) return j
    }
    if (f.session_id) {
      const j = latestBefore(i, g => g.session_id === f.session_id)
      if (j >= 0) return j
      let s = byId.get(f.session_id)
      const seen = new Set()
      while (s && s.previous_session_hash && !seen.has(s.id)) {
        seen.add(s.id)
        const parent = byHash.get(s.previous_session_hash)
        if (!parent) break
        const k = latestBefore(i, g => g.session_id === parent.id)
        if (k >= 0) {
          // Do not jump backwards past a newer manual pin / safety snapshot on this same device
          if (dev) {
            const newerSameDev = latestBefore(i, (g, idx) => idx > k && (g.isLive ? currentDevice : g.device_id) === dev)
            if (newerSameDev > k) return newerSameDev
          }
          return k
        }
        s = parent
      }
    }
    if (dev) {
      const j = latestBefore(i, g => (g.isLive ? currentDevice : g.device_id) === dev)
      if (j >= 0) return j
    }
    return i - 1
  })
}

// For legacy DBs where a session's closing snapshot was deduped against a manual pin
// taken right before session_end, attribute that manual pin to the orphaned session.
export function resolveFrameSessionId(frames, parents, i) {
  const f = frames?.[i]
  if (!f) return null
  if (f.session_id) return f.session_id
  if (f.kind !== 'manual' || f.isMerge || f.isRestore || f.isFindReplace) return null
  const p = parents?.[i] ?? -1
  if (p < 0) return null
  const parentSid = frames[p]?.session_id
  if (!parentSid) return null
  for (let j = p + 1; j < frames.length; j++) {
    if (frames[j]?.session_id === parentSid) return null
  }
  return parentSid
}

// Apply a full inlineChange edit list (including Kamikaze & Paste bursts) to a string.
export function applyEdits(str, edits) {
  let s = str
  for (const e of edits) {
    if (e.type === 'ins') s = s.slice(0, e.pos) + e.ch + s.slice(e.pos)
    else if (e.type === 'paste_ins') s = s.slice(0, e.pos) + e.text + s.slice(e.pos)
    else if (e.type === 'del') s = s.slice(0, e.pos) + s.slice(e.pos + 1)
    else if (e.type === 'kamikaze_del') s = s.slice(0, e.pos) + s.slice(e.pos + e.length)
  }
  return s
}

// Turn a writing session's captured ops into a per-inserted-char delay stream (ms),
// so a matched edit is typed with the writer's real cadence/pauses. Returns null
// when the ops don't reasonably match the text added in this transition — the
// caller then falls back to synthetic pacing (content is snapshot-driven either way).
export function buildCadence(ops, insCount, addedText) {
  if (!ops || !ops.length || !insCount) return null
  const stream = []
  let opsText = ''
  for (const o of ops) {
    if (o.op_type !== 'insert' && o.op_type !== 'paste') continue
    const txt = (o.text_content || '').replace(NBSP, '')
    if (!txt.length) continue
    opsText += txt
    const per = Math.max(6, Math.min(180, Math.round((o.duration_ms || 0) / txt.length)))
    for (let k = 0; k < txt.length; k++) stream.push(per)
  }
  if (!stream.length) return null
  const A = addedText.replace(/\s+/g, '').length
  const O = opsText.replace(/\s+/g, '').length
  if (A > 0) { const r = O / A; if (r < 0.5 || r > 2) return null }
  const out = new Array(insCount)
  for (let i = 0; i < insCount; i++) out[i] = i < stream.length ? stream[i] : 40
  return out
}

// Per-word typing-speed pacing from a session's `wpm_trace` — [para, wordOffset, wpm]
// triples recorded by the editor (offsets computed live at typing time, so mid-session
// deletions self-correct). Each inserted char is matched to its (block, word) in
// the end-state text; chars with no sample (or past the trace) play at a default
// 40 WPM. Returns null when the trace clearly doesn't belong to this transition.
const clampWpm = (w) => Math.max(10, Math.min(300, Math.round(w) || 40))
export function buildWpmCadence(trace, insKeys, insCount) {
  if (!trace || !trace.length || !insCount || !insKeys || insKeys.length !== insCount) return null
  const byKey = new Map()
  for (const t of trace) {
    if (!Array.isArray(t) || t.length < 3) return null
    byKey.set(`${t[0]}:${t[1]}`, clampWpm(t[2])) // later samples (retypes) win
  }
  let matched = 0
  const out = new Array(insCount)
  for (let i = 0; i < insCount; i++) {
    const w = byKey.get(insKeys[i])
    if (w != null) { out[i] = 12000 / w; matched++ }
    else out[i] = 300 // 40 WPM default
  }
  if (matched / insCount < 0.15) return null
  return out
}

// Word index (whitespace-token ordinal) of every char position in a paragraph.
export function wordIndexArray(text) {
  const out = new Array(text.length)
  let w = -1
  let inWord = false
  for (let i = 0; i < text.length; i++) {
    if (/\s/.test(text[i])) { inWord = false; out[i] = Math.max(0, w) }
    else {
      if (!inWord) { w++; inWord = true }
      out[i] = w
    }
  }
  return out
}

// Final index (in the end-state paragraph) of each non-transient ins char, in edit order.
export function insCharFinalPositions(before, edits) {
  const live = []
  for (const ch of (before || '')) live.push({ ch })
  const marked = []
  for (const e of edits) {
    if (e.type === 'del') { if (e.pos >= 0 && e.pos < live.length) live.splice(e.pos, 1) }
    else if (e.type === 'kamikaze_del') {
      if (e.pos >= 0 && e.pos < live.length) live.splice(e.pos, e.length)
    } else if (e.type === 'paste_ins') {
      let p = e.pos
      for (const ch of (e.text || '')) live.splice(p++, 0, { ch })
    } else if (e.type === 'ins') {
      const o = e._transient ? { ch: e.ch } : { slot: marked.length }
      if (!e._transient) marked.push(o)
      live.splice(e.pos, 0, o)
    }
  }
  const out = new Array(marked.length).fill(0)
  let idx = 0
  for (const o of live) { if (o.slot !== undefined) out[o.slot] = idx; idx++ }
  return out
}

// Build WPM lookup keys using block indices & within-block word offsets so chapters
// containing lists or <br> stay aligned with pentimentoRecorder's block-based wpm_trace.
export function buildTransitionWpmKeys(targetHtml, txSteps, nextParas = null, blockMeta = null) {
  const { lines, lineToBlock, lineWordBase } = blockMeta || cleanProseWithBlocks(targetHtml)
  const paras = nextParas || lines
  const insRefs = []
  const insKeys = []
  let addedAll = ''
  const wordIdCache = new Map()
  for (const st of txSteps) {
    addedAll += (st._added || '')
    const hasRealIns = (st.edits || []).some(e => e.type === 'ins' && !e._transient)
    if (!hasRealIns) continue
    let wordIds = wordIdCache.get(st.index)
    if (!wordIds) {
      wordIds = wordIndexArray(paras[st.index] || '')
      wordIdCache.set(st.index, wordIds)
    }
    const finals = insCharFinalPositions(st._before || '', st.edits)
    const blockIdx = lineToBlock[st.index] ?? st.index
    const wordBase = lineWordBase[st.index] ?? 0
    let k = 0
    for (const e of st.edits) {
      if (e.type !== 'ins' || e._transient) continue
      insRefs.push(e)
      const localWord = wordIds[finals[k++]] ?? 0
      insKeys.push(`${blockIdx}:${wordBase + localWord}`)
    }
  }
  return { insRefs, insKeys, addedAll }
}

// Provenance runes: walk the steps up to the current playback position,
// maintaining each paragraph's source mix ({ h, p, m } char counts).
export function deriveSrcTallies(simSteps, currentStepIndex) {
  const map = {}
  if (!simSteps) return map
  const shiftFrom = (from, delta) => {
    const shifted = {}
    for (const k of Object.keys(map)) {
      const n = parseInt(k, 10)
      if (delta < 0 && n === from) continue
      shifted[n >= from ? n + delta : n] = map[k]
    }
    for (const k of Object.keys(map)) delete map[k]
    Object.assign(map, shifted)
  }
  const end = Math.min(currentStepIndex, simSteps.length - 1)
  for (let i = 0; i <= end; i++) {
    const st = simSteps[i]
    if (st.type === 'set') {
      for (const k of Object.keys(map)) delete map[k]
    } else if (st.type === 'edit') {
      if (st.kind === 'del') {
        shiftFrom(st.index, -1)
      } else {
        if (st.kind === 'add') shiftFrom(st.index, 1)
        if (st._tally) {
          if (st.kind === 'mod' && map[st.index]) {
            const cur = map[st.index]
            map[st.index] = {
              h: (cur.h || 0) + (st._tally.h || 0),
              p: (cur.p || 0) + (st._tally.p || 0),
              m: (cur.m || 0) + (st._tally.m || 0),
            }
          } else {
            map[st.index] = { h: st._tally.h || 0, p: st._tally.p || 0, m: st._tally.m || 0 }
          }
        } else if (st.kind === 'add') {
          map[st.index] = null
        }
      }
    }
  }
  return map
}

export function formatReplaySnapshotLabel(snap, ordinal, isStart, t) {
  const tr = (key, fallback, vars) => {
    if (typeof t === 'function') return t(key, fallback, vars)
    if (!vars) return fallback
    return fallback.replace(/\{\{(\w+)\}\}/g, (_, k) => String(vars[k] ?? ''))
  }
  if (snap?.isLive && !snap?.session_id) return tr('pentimento.finalState', 'Final state')
  if (snap?.isMerge) return tr('pentimento.mergeStep', 'Copies merged')
  if (snap?.kind === 'pre_restore') return tr('history.beforeRestore', 'Before restore')
  if (snap?.kind === 'pre_replace') return tr('history.beforeReplace', 'Before find & replace')
  if (snap?.kind === 'pre_link') return tr('history.beforeLinking', 'Before names were linked')
  if (snap?.kind === 'manual') {
    const base = tr('history.pinned', 'Pinned')
    return snap.label ? `${base} · ${snap.label}` : base
  }
  if (snap?.kind === 'sync') return tr('history.fromSync', 'From another device')
  const n = typeof snap?.session_num === 'number' ? snap.session_num : ordinal
  return isStart
    ? tr('pentimento.sessionStart', 'Session {{n}} — start', { n })
    : tr('history.session', 'Session {{n}}', { n })
}

// Partition a contiguous deleted span into word-sized right-to-left Kamikaze explosions.
// Returns the replacement edits (always yielding the identical post-delete string).
function splitDeletedSpanToKamikaze(spanStart, spanText) {
  const words = []
  const re = /\S+/g
  let m
  while ((m = re.exec(spanText)) !== null) {
    words.push({ start: m.index, word: m[0] })
  }
  if (!words.length) {
    const out = []
    for (let k = spanText.length - 1; k >= 0; k--) {
      out.push({ type: 'del', pos: spanStart + k, ch: spanText[k] })
    }
    return out
  }
  const chunks = words.map((w, i) => ({
    start: i === 0 ? 0 : w.start,
    end: i === words.length - 1 ? spanText.length : words[i + 1].start,
    word: w.word,
  }))
  const out = []
  for (let i = chunks.length - 1; i >= 0; i--) {
    const c = chunks[i]
    out.push({
      type: 'kamikaze_del',
      pos: spanStart + c.start,
      length: c.end - c.start,
      word: c.word,
      delay: 320,
    })
  }
  return out
}

// Convert a contiguous run of single-char `del` edits (with descending pos) into
// spanStart + spanText. Returns null if edits aren't a simple contiguous run.
function extractContiguousDelRun(runDels) {
  if (!runDels.length) return null
  const ordered = [...runDels].sort((a, b) => a.pos - b.pos)
  const start = ordered[0].pos
  for (let i = 1; i < ordered.length; i++) {
    if (ordered[i].pos !== ordered[i - 1].pos + 1) return null
  }
  if (ordered.some(d => typeof d.ch !== 'string' || d.ch.length !== 1)) return null
  return { start, text: ordered.map(d => d.ch).join('') }
}

const MAX_TRANSIENT_WORDS_PER_PARA = 25

// Group chronological machine-delete ops into reading-order bursts, keeping separate
// wipe episodes (separated by human typing/edits) distinct and preserving char_offset.
function extractKamikazeBursts(sessionOps) {
  const bursts = []
  let active = null
  const flush = () => {
    if (active && active.words.length) bursts.push(active)
    active = null
  }
  for (const o of (sessionOps || [])) {
    if (o.op_type === 'delete' && o.source === 'machine' && (o.text_content || '').trim()) {
      const para = o.para_index || 0
      const hasOffset = typeof o.char_offset === 'number' && o.char_offset >= 0
      const off = hasOffset ? o.char_offset : null
      const toks = (o.text_content || '').trim().split(/\s+/).filter(Boolean)
      if (!toks.length) continue
      if (active && active.para === para && active.hasOffset && hasOffset && off <= active.offset) {
        active.words = [...toks, ...active.words].slice(0, MAX_TRANSIENT_WORDS_PER_PARA)
        active.offset = off
      } else if (active && active.para === para && !active.hasOffset && !hasOffset) {
        for (const tok of toks) {
          if (active.words.length < MAX_TRANSIENT_WORDS_PER_PARA) active.words.push(tok)
        }
      } else {
        flush()
        active = {
          para,
          offset: off,
          hasOffset,
          words: toks.slice(0, MAX_TRANSIENT_WORDS_PER_PARA),
        }
      }
    } else if (o.op_type === 'insert' || o.op_type === 'paste' || (o.op_type === 'delete' && o.source !== 'machine')) {
      flush()
    }
  }
  flush()
  return bursts
}

function snapToWordBoundary(text, rawOffset) {
  const target = Math.max(0, Math.min(text.length, rawOffset))
  const isBoundary = (p) => p === 0 || p === text.length || /\s/.test(text[p - 1])
  if (isBoundary(target)) return target
  for (let d = 1; d <= 16; d++) {
    if (target - d >= 0 && isBoundary(target - d)) return target - d
    if (target + d <= text.length && isBoundary(target + d)) return target + d
  }
  return target
}

function buildKamikazeBurstEdits(curText, basePos, words) {
  const left = curText.slice(0, basePos)
  const right = curText.slice(basePos)
  const prefix = left.length > 0 && !/\s$/.test(left) ? ' ' : ''
  const suffix = right.length > 0 && !/^\s/.test(right) ? ' ' : ''
  const burstText = prefix + words.join(' ') + suffix
  const edits = []
  for (let k = 0; k < burstText.length; k++) {
    edits.push({ type: 'ins', pos: basePos + k, ch: burstText[k], _transient: true })
  }
  edits.push({ type: 'kamikaze_warn', delay: 450 })
  edits.push(...splitDeletedSpanToKamikaze(basePos, burstText))
  return edits
}

function applyOneEditToStr(str, e) {
  if (e.type === 'ins') return str.slice(0, e.pos) + e.ch + str.slice(e.pos)
  if (e.type === 'paste_ins') return str.slice(0, e.pos) + e.text + str.slice(e.pos)
  if (e.type === 'del') return str.slice(0, e.pos) + str.slice(e.pos + 1)
  if (e.type === 'kamikaze_del') return str.slice(0, e.pos) + str.slice(e.pos + e.length)
  return str
}

function spliceKamikazeBurstsIntoEdits(beforeText, endText, edits, bursts) {
  const positioned = []
  const trailing = []
  for (const b of bursts) {
    if (typeof b.localOffset === 'number' && b.localOffset >= 0) {
      positioned.push({
        targetPos: snapToWordBoundary(endText, b.localOffset),
        words: b.words,
      })
    } else {
      trailing.push(b)
    }
  }
  positioned.sort((a, b) => a.targetPos - b.targetPos)

  const out = []
  let cur = beforeText || ''
  let pIdx = 0

  for (let i = 0; i < edits.length; i++) {
    const e = edits[i]
    while (pIdx < positioned.length) {
      const tp = positioned[pIdx].targetPos
      const ready = (tp === 0 && cur.length === 0) ||
        (cur.length >= tp && (e.type === 'ins' || e.type === 'paste_ins') && e.pos >= tp)
      if (!ready) break
      const pos = Math.min(tp, cur.length)
      out.push(...buildKamikazeBurstEdits(cur, pos, positioned[pIdx].words))
      pIdx++
    }
    out.push(e)
    cur = applyOneEditToStr(cur, e)
  }

  while (pIdx < positioned.length) {
    const pos = Math.min(positioned[pIdx].targetPos, cur.length)
    out.push(...buildKamikazeBurstEdits(cur, pos, positioned[pIdx].words))
    pIdx++
  }
  for (const b of trailing) {
    out.push(...buildKamikazeBurstEdits(cur, cur.length, b.words))
  }
  return out
}

// Transform a Kamikaze session's replay steps so machine-triggered deletions play with
// the Kamikaze explosion effect — both when net text was removed (Case A) and when the
// author retyped past mid-session Kamikaze wipes (Case B). Always preserves end-state text.
export function applyKamikazeReplay(txSteps, sessionOps, currentParas, targetLineToBlock = []) {
  const machineDels = (sessionOps || []).filter(
    o => o.op_type === 'delete' && o.source === 'machine' && (o.text_content || '').trim()
  )
  if (!machineDels.length) {
    return { steps: txSteps, kamikazeDeletedWords: 0 }
  }

  const kamikazeDeletedWords = countWords(machineDels.map(o => o.text_content).join(' '))
  const hasHumanDels = (sessionOps || []).some(o => o.op_type === 'delete' && o.source !== 'machine')
  const machineWords = new Set()
  for (const o of machineDels) {
    for (const w of (o.text_content || '').toLowerCase().match(/[\p{L}\p{N}]+/gu) || []) {
      machineWords.add(w)
    }
  }

  const steps = txSteps.map(st => ({ ...st, edits: [...(st.edits || [])] }))
  let convertedNetDels = false

  // Case A: Convert net deletions in the snapshot diff into word-explosion bursts.
  for (const st of steps) {
    if (st.type !== 'edit' || (st.kind !== 'mod' && st.kind !== 'del') || !st.edits.length) continue
    const nextEdits = []
    let warnedInStep = false
    let i = 0
    while (i < st.edits.length) {
      if (st.edits[i].type !== 'del') {
        nextEdits.push(st.edits[i++])
        continue
      }
      const run = []
      while (i < st.edits.length && st.edits[i].type === 'del') {
        run.push(st.edits[i++])
      }
      const span = extractContiguousDelRun(run)
      const spanWords = span ? (span.text.toLowerCase().match(/[\p{L}\p{N}]+/gu) || []) : []
      const matchesMachine = span && spanWords.length > 0 && (!hasHumanDels || spanWords.some(w => machineWords.has(w)))
      if (matchesMachine) {
        if (!warnedInStep) {
          nextEdits.push({ type: 'kamikaze_warn', delay: 420 })
          warnedInStep = true
        }
        nextEdits.push(...splitDeletedSpanToKamikaze(span.start, span.text))
        convertedNetDels = true
      } else {
        nextEdits.push(...run)
      }
    }
    st.edits = nextEdits
  }

  if (convertedNetDels) {
    return { steps, kamikazeDeletedWords }
  }

  // Case B: Mid-session Kamikaze wipes (retyped past, or zero-net-change).
  // Reconstruct end-state paragraphs after txSteps and splice transient bursts near their recorded offsets.
  const endParas = [...(currentParas || [])]
  for (const st of steps) {
    if (st.type !== 'edit') continue
    if (st.kind === 'add') endParas.splice(st.index, 0, applyEdits('', st.edits))
    else if (st.kind === 'mod') endParas[st.index] = applyEdits(endParas[st.index] || '', st.edits)
    else if (st.kind === 'del') endParas.splice(st.index, 1)
  }

  const blockToLines = new Map()
  for (let li = 0; li < targetLineToBlock.length; li++) {
    const blk = targetLineToBlock[li]
    const arr = blockToLines.get(blk) || []
    arr.push(li)
    blockToLines.set(blk, arr)
  }
  const maxLine = Math.max(0, endParas.length - 1)
  const burstsByLine = new Map()
  for (const b of extractKamikazeBursts(sessionOps)) {
    let lineIdx
    let localOffset = b.offset
    const blockLines = blockToLines.get(b.para)
    if (blockLines && blockLines.length) {
      if (b.offset == null) {
        lineIdx = Math.max(0, Math.min(maxLine, blockLines[blockLines.length - 1]))
      } else {
        let rem = b.offset
        lineIdx = blockLines[blockLines.length - 1]
        for (const li of blockLines) {
          const lineLen = (endParas[li] || '').length
          if (rem <= lineLen) {
            lineIdx = li
            break
          }
          rem -= lineLen + 1
        }
        lineIdx = Math.max(0, Math.min(maxLine, lineIdx))
        localOffset = Math.max(0, rem)
      }
    } else {
      lineIdx = Math.max(0, Math.min(maxLine, b.para))
    }
    const list = burstsByLine.get(lineIdx) || []
    list.push({ localOffset, words: b.words })
    burstsByLine.set(lineIdx, list)
  }

  for (const [lineIdx, lineBursts] of burstsByLine) {
    const endText = endParas[lineIdx] || ''
    const totalWords = lineBursts.reduce((acc, b) => acc + b.words.length, 0)
    const existing = steps.find(st => st.type === 'edit' && (st.kind === 'mod' || st.kind === 'add') && st.index === lineIdx)
    if (existing) {
      const beforeText = existing.kind === 'add' ? '' : (existing._before || '')
      existing.edits = spliceKamikazeBurstsIntoEdits(beforeText, endText, existing.edits, lineBursts)
      existing.deletedWords = (existing.deletedWords || 0) + totalWords
    } else {
      steps.push({
        type: 'edit',
        kind: 'mod',
        index: lineIdx,
        edits: spliceKamikazeBurstsIntoEdits(endText, endText, [], lineBursts),
        deletedWords: totalWords,
        _added: '',
        _before: endText,
        _tally: null,
      })
    }
  }

  return { steps, kamikazeDeletedWords }
}

function normPasteStr(s) {
  return (s || '').replace(/\r\n/g, '\n').replace(/\uFFFC/g, '\n').replace(/\u00a0/g, ' ')
}

function expandLineRanges(ranges) {
  if (!Array.isArray(ranges) || !ranges.length) return null
  const set = new Set()
  for (const r of ranges) {
    if (Array.isArray(r)) {
      const a = r[0] | 0
      const b = (r[1] ?? a) | 0
      for (let idx = a; idx <= b; idx++) set.add(idx)
    } else if (typeof r === 'number') {
      set.add(r | 0)
    }
  }
  return set.size ? set : null
}

// Convert pasted lines/spans into instant `paste_ins` bursts with a `paste_banner`
// and accurate per-line provenance tallies so large pastes aren't replayed keystroke-by-keystroke.
export function applyPasteReplay(txSteps, sessionOps = [], pastedLineRanges = null) {
  const pastedLineSet = expandLineRanges(pastedLineRanges)
  const pasteOps = (sessionOps || []).filter(
    o => (o.op_type === 'paste' || o.source === 'paste') && (o.text_content || '').trim()
  )
  if (!pasteOps.length && !pastedLineSet) {
    return { steps: txSteps, pastedWords: 0 }
  }

  const exactPasteLines = new Set()
  const pastePieces = []
  for (const o of pasteOps) {
    const norm = normPasteStr(o.text_content)
    for (const ln of norm.split('\n')) {
      const t = ln.trim()
      if (t) {
        exactPasteLines.add(t)
        if (t.length >= 16) pastePieces.push(t)
      }
    }
  }

  // Avoid misclassifying short typed lines as paste if a human insert op also emitted them
  const humanInsertLines = new Set()
  for (const o of (sessionOps || [])) {
    if (o.op_type === 'insert' && o.source !== 'paste') {
      const t = normPasteStr(o.text_content).trim()
      if (t) humanInsertLines.add(t)
    }
  }

  const steps = txSteps.map(st => ({ ...st, edits: [...(st.edits || [])] }))
  let totalPastedWords = 0
  let firstPasteStep = null
  let firstPasteEditIdx = -1

  for (const st of steps) {
    if (st.type !== 'edit' || (st.kind !== 'add' && st.kind !== 'mod') || !st.edits.length) continue
    const lineForcedPaste = pastedLineSet ? pastedLineSet.has(st.index) : false

    const nextEdits = []
    let typedChars = 0
    let pastedChars = 0
    let i = 0
    while (i < st.edits.length) {
      const ed = st.edits[i]
      if (ed.type !== 'ins' || ed._transient) {
        nextEdits.push(ed)
        i++
        continue
      }
      // Collect contiguous non-transient `ins` run
      const run = []
      while (i < st.edits.length && st.edits[i].type === 'ins' && !st.edits[i]._transient) {
        run.push(st.edits[i++])
      }
      const runText = run.map(r => r.ch).join('')
      const normRun = normPasteStr(runText).trim()

      if (lineForcedPaste && normRun.length > 0) {
        const wc = countWords(runText)
        totalPastedWords += wc
        pastedChars += runText.length
        if (!firstPasteStep) {
          firstPasteStep = st
          firstPasteEditIdx = nextEdits.length
        }
        nextEdits.push({ type: 'paste_ins', pos: run[0].pos, text: runText, wordCount: wc, delay: 30 })
        continue
      }

      const isWholePaste = normRun.length > 0 && (
        (exactPasteLines.has(normRun) && (normRun.length >= 16 || !humanInsertLines.has(normRun))) ||
        (normRun.length >= 24 && pastePieces.some(p => p.includes(normRun))) ||
        (normRun.length >= 14 && !humanInsertLines.has(normRun) && pastePieces.some(
          p => p.startsWith(normRun.slice(0, 14)) || p.endsWith(normRun.slice(-14))
        )) ||
        (normRun.length >= 28 && !humanInsertLines.has(normRun) && pastePieces.some(
          p => p.includes(normRun.slice(Math.floor(normRun.length / 4), Math.floor(normRun.length / 4) + 16))
        ))
      )
      if (isWholePaste) {
        const wc = countWords(runText)
        totalPastedWords += wc
        pastedChars += runText.length
        if (!firstPasteStep) {
          firstPasteStep = st
          firstPasteEditIdx = nextEdits.length
        }
        nextEdits.push({ type: 'paste_ins', pos: run[0].pos, text: runText, wordCount: wc, delay: 30 })
        continue
      }

      // Check inline pasted substring inside a single run (e.g. typed prefix + pasted block)
      let matchedSlice = null
      if (normRun.length >= 24) {
        for (const piece of pastePieces) {
          const hit = runText.indexOf(piece)
          if (hit >= 0) {
            matchedSlice = { start: hit, end: hit + piece.length }
            break
          }
        }
      }
      if (matchedSlice) {
        const { start, end } = matchedSlice
        for (let k = 0; k < start; k++) {
          nextEdits.push(run[k])
          typedChars++
        }
        const sliceText = runText.slice(start, end)
        const wc = countWords(sliceText)
        totalPastedWords += wc
        pastedChars += sliceText.length
        if (!firstPasteStep) {
          firstPasteStep = st
          firstPasteEditIdx = nextEdits.length
        }
        nextEdits.push({ type: 'paste_ins', pos: run[start].pos, text: sliceText, wordCount: wc, delay: 30 })
        for (let k = end; k < run.length; k++) {
          nextEdits.push(run[k])
          typedChars++
        }
      } else {
        nextEdits.push(...run)
        typedChars += runText.length
      }
    }

    st.edits = nextEdits
    if (pastedChars > 0) {
      const mChars = st._tally?.m || 0
      st._tally = { h: typedChars, p: pastedChars, m: mChars }
    } else if (typedChars > 0 && (pasteOps.length > 0 || Boolean(pastedLineSet)) && st._tally && st._tally.p > 0) {
      // Typed line sharing a block index with a paste shouldn't inherit the block's paste tally
      st._tally = { h: typedChars, p: 0, m: st._tally.m || 0 }
    }
  }

  if (firstPasteStep && totalPastedWords > 0) {
    firstPasteStep.edits.splice(firstPasteEditIdx, 0, {
      type: 'paste_banner',
      wordCount: totalPastedWords,
      delay: 750,
    })
  }

  return { steps, pastedWords: totalPastedWords }
}

const isPurePasteStep = (st) => (
  st?.type === 'edit' &&
  (st.kind === 'add' || st.kind === 'mod') &&
  !(st.deletedWords > 0) &&
  Array.isArray(st.edits) &&
  st.edits.length > 0 &&
  st.edits.every(e => e.type === 'paste_ins')
)

const isBlankAddStep = (st) => (
  st?.type === 'edit' &&
  st.kind === 'add' &&
  !(st.deletedWords > 0) &&
  (!st.edits || st.edits.length === 0)
)

// Collect a contiguous chunk of pure paste_ins steps (bridging blank separator lines
// only when followed by more paste_ins steps) so large pastes appear in one instant pop.
export function collectInstantPasteBatch(simSteps, startIndex, charIndex) {
  if (!Array.isArray(simSteps) || startIndex < 0 || startIndex >= simSteps.length) return null
  const first = simSteps[startIndex]
  if (!first || first.type !== 'edit' || (first.kind !== 'add' && first.kind !== 'mod') || first.deletedWords > 0) {
    return null
  }
  const edits = first.edits || []
  if (charIndex < 0 || charIndex >= edits.length) return null
  for (let i = 0; i < charIndex; i++) {
    if (edits[i].type !== 'paste_banner' && edits[i].type !== 'kamikaze_warn') return null
  }
  const tail = edits.slice(charIndex)
  if (!tail.length || !tail.every(e => e.type === 'paste_ins')) return null

  let endIndex = startIndex + 1
  while (endIndex < simSteps.length) {
    if (isPurePasteStep(simSteps[endIndex])) {
      endIndex++
      continue
    }
    if (isBlankAddStep(simSteps[endIndex])) {
      let probe = endIndex + 1
      while (probe < simSteps.length && isBlankAddStep(simSteps[probe])) probe++
      if (probe < simSteps.length && isPurePasteStep(simSteps[probe])) {
        endIndex = probe + 1
        continue
      }
    }
    break
  }

  return { endIndex, steps: simSteps.slice(startIndex, endIndex) }
}

export function applyPasteBatchToParas(prevParas, batchSteps) {
  const nextParas = [...(prevParas || [])]
  let caretPara = null
  let caretOffset = 0
  for (const st of batchSteps || []) {
    if (st.type !== 'edit') continue
    if (st.kind === 'add') {
      const text = applyEdits('', st.edits || [])
      nextParas.splice(st.index, 0, text)
      caretPara = st.index
      const lastPaste = [...(st.edits || [])].reverse().find(e => e.type === 'paste_ins')
      caretOffset = lastPaste ? lastPaste.pos + (lastPaste.text || '').length : text.length
    } else if (st.kind === 'mod') {
      const prev = nextParas[st.index] || ''
      const text = applyEdits(prev, st.edits || [])
      nextParas[st.index] = text
      caretPara = st.index
      const lastPaste = [...(st.edits || [])].reverse().find(e => e.type === 'paste_ins')
      caretOffset = lastPaste ? lastPaste.pos + (lastPaste.text || '').length : text.length
    }
  }
  return { nextParas, caretPara, caretOffset }
}

// ── In-session rewrite & deletion reconstruction (Method A) ──────────────────

export const MIN_MID_DELETE_CHARS = 4
export const MAX_MID_FRAMES_PER_SESSION = 60

const FLAT_BLOCK_TAGS = new Set([
  'p', 'div', 'ul', 'ol', 'li', 'blockquote', 'pre',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'table',
])
const FLAT_VOID_BLOCK_TAGS = new Set(['hr'])
const FLAT_MARKER_RE = /\{\{[a-z_]+:[^|}]+\|([^}]*)\}\}/gi

function decodeBasicHtmlEntities(s) {
  if (!s || !s.includes('&')) return s
  return s.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|nbsp|amp|lt|gt|quot|apos);/g, (m, code) => {
    if (code === 'nbsp') return '\u00a0'
    if (code === 'amp') return '&'
    if (code === 'lt') return '<'
    if (code === 'gt') return '>'
    if (code === 'quot') return '"'
    if (code === 'apos') return "'"
    if (code.startsWith('#x') || code.startsWith('#X')) {
      const cp = parseInt(code.slice(2), 16)
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : m
    }
    if (code.startsWith('#')) {
      const cp = parseInt(code.slice(1), 10)
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : m
    }
    return m
  })
}

export function htmlToFlat(html) {
  if (!html) return ''
  const hasAnyBlock = /<(p|div|li|ul|ol|h[1-6]|blockquote|pre|hr|table)\b/i.test(html)
  if (!hasAnyBlock) {
    return decodeBasicHtmlEntities(
      html
        .replace(FLAT_MARKER_RE, '$1')
        .replace(/<br\s*\/?>|<img\b[^>]*>/gi, '\uFFFC')
        .replace(/<[^>]+>/g, '')
    ).replace(/\r\n/g, '\n')
  }

  const blocks = []
  let cur = null
  let depth = 0
  const tagRe = /<([^>]+)>/g
  let lastIdx = 0
  let match

  const pushText = (rawChunk) => {
    const cleaned = decodeBasicHtmlEntities(rawChunk.replace(FLAT_MARKER_RE, '$1')).replace(/\r\n/g, '\n')
    if (depth > 0 && cur !== null) {
      cur.push(cleaned)
    } else if (/\S/.test(cleaned)) {
      if (cur !== null) cur.push(cleaned)
      else blocks.push(cleaned)
    }
  }

  while ((match = tagRe.exec(html)) !== null) {
    if (match.index > lastIdx) pushText(html.slice(lastIdx, match.index))
    lastIdx = match.index + match[0].length

    const raw = match[1].trim()
    const tm = /^(\/?)([a-z][a-z0-9]*)(?:\s[\s\S]*?)?(\/?)$/i.exec(raw)
    if (!tm) continue
    const isClose = tm[1] === '/'
    const tag = tm[2].toLowerCase()
    const isSelfClose = tm[3] === '/'

    if (!isClose && FLAT_VOID_BLOCK_TAGS.has(tag)) {
      if (depth === 0) blocks.push('')
    } else if (FLAT_BLOCK_TAGS.has(tag) && !isSelfClose) {
      if (!isClose) {
        if (depth === 0) cur = []
        depth++
      } else {
        depth = Math.max(0, depth - 1)
        if (depth === 0 && cur !== null) {
          blocks.push(cur.join(''))
          cur = null
        }
      }
    } else if (!isClose && (tag === 'br' || tag === 'img')) {
      if (depth > 0 && cur !== null) cur.push('\uFFFC')
    }
  }
  if (lastIdx < html.length) pushText(html.slice(lastIdx))
  if (cur !== null) blocks.push(cur.join(''))
  return blocks.join('\n')
}

export function flatToDisplayWithBlocks(flat) {
  if (!flat) return { text: '', lines: [''], lineToBlock: [0], lineWordBase: [0] }
  const norm = flat.replace(/\r\n/g, '\n')
  const chars = []
  const charBlocks = []
  let blockIdx = 0
  for (let i = 0; i < norm.length; i++) {
    const ch = norm[i]
    if (ch === '\n') {
      chars.push('\n')
      charBlocks.push(blockIdx)
      blockIdx++
    } else if (ch === '\uFFFC') {
      chars.push('\n')
      charBlocks.push(blockIdx)
    } else {
      chars.push(ch)
      charBlocks.push(blockIdx)
    }
  }

  const compactChars = []
  const compactBlocks = []
  for (let i = 0; i < chars.length; i++) {
    if (chars[i] === ' ' || chars[i] === '\t') {
      let j = i + 1
      while (j < chars.length && (chars[j] === ' ' || chars[j] === '\t')) j++
      if (j < chars.length && chars[j] === '\n') {
        i = j - 1
        continue
      }
    }
    compactChars.push(chars[i])
    compactBlocks.push(charBlocks[i])
  }

  let start = 0
  let end = compactChars.length - 1
  while (start <= end && /\s/.test(compactChars[start])) start++
  while (end >= start && /\s/.test(compactChars[end])) end--
  if (start > end) return { text: '', lines: [''], lineToBlock: [0], lineWordBase: [0] }

  const trimmedChars = compactChars.slice(start, end + 1)
  const trimmedBlocks = compactBlocks.slice(start, end + 1)
  const text = trimmedChars.join('')
  const lines = []
  const lineToBlock = []
  let lineStart = 0
  for (let i = 0; i <= trimmedChars.length; i++) {
    if (i === trimmedChars.length || trimmedChars[i] === '\n') {
      lines.push(trimmedChars.slice(lineStart, i).join(''))
      const blkIdx = lineStart < i
        ? trimmedBlocks[lineStart]
        : (i < trimmedBlocks.length ? trimmedBlocks[i] : (lineToBlock[lineToBlock.length - 1] ?? 0))
      lineToBlock.push(blkIdx)
      lineStart = i + 1
    }
  }

  const lineWordBase = []
  const blockWords = new Map()
  for (let i = 0; i < lines.length; i++) {
    const blk = lineToBlock[i]
    const prev = blockWords.get(blk) || 0
    lineWordBase.push(prev)
    const count = (lines[i].match(/\S+/g) || []).length
    blockWords.set(blk, prev + count)
  }

  return { text, lines, lineToBlock, lineWordBase }
}

const MARKER_OP_TYPES = new Set(['merge', 'restore', 'find_replace'])

export function applyFlatOp(flat, op) {
  if (!op || op.op_type === 'pause' || MARKER_OP_TYPES.has(op.op_type)) return flat
  const para = op.para_index ?? 0
  const offset = op.char_offset ?? 0
  if (para < 0 || offset < 0) return null
  const lines = flat.split('\n')
  if (para >= lines.length) return null
  let base = 0
  for (let i = 0; i < para; i++) base += lines[i].length + 1
  const at = base + offset

  if (op.op_type === 'delete') {
    const txt = op.text_content || ''
    const len = op.length || txt.length
    if (at + len > flat.length) return null
    const got = flat.slice(at, at + len)
    if (got !== txt && got.replace(/\u00a0/g, ' ') !== txt.replace(/\u00a0/g, ' ')) return null
    return flat.slice(0, at) + flat.slice(at + len)
  }
  if (op.op_type === 'insert' || op.op_type === 'paste') {
    if (at > flat.length) return null
    const txt = op.text_content || ''
    return flat.slice(0, at) + txt + flat.slice(at)
  }
  return flat
}

function linesEqual(a, b) {
  if (!a || !b || a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
  return true
}

function isNbspSwapDelete(ops, idx) {
  const o = ops[idx]
  if (!o || o.op_type !== 'delete' || o.text_content !== '\u00a0') return false
  for (let j = idx + 1; j < ops.length; j++) {
    const nxt = ops[j]
    if (!nxt || nxt.op_type === 'pause' || MARKER_OP_TYPES.has(nxt.op_type)) continue
    return (nxt.op_type === 'insert' || nxt.op_type === 'paste') &&
      (nxt.text_content || '').startsWith(' ') &&
      (nxt.text_content || '').length <= 2
  }
  return false
}

export function buildMidSessionFrames(startHtml, endHtml, sessionOps, startLines, endLines, maxFrames = MAX_MID_FRAMES_PER_SESSION) {
  void endHtml
  if (!Array.isArray(sessionOps) || !sessionOps.length) return { mids: [], tailOpStart: 0 }

  const startFlat = htmlToFlat(startHtml || '')
  const startDisplay = flatToDisplayWithBlocks(startFlat)
  if (Array.isArray(startLines) && !linesEqual(startDisplay.lines, startLines)) {
    return { mids: [], tailOpStart: 0 }
  }

  let curFlat = startFlat
  let lastEmittedFlat = startFlat
  let lastEmitOpIdx = 0
  let dirtyPara = null
  let hadInsertSinceEmit = false
  const candidates = []

  const emitCandidate = (opIdx) => {
    candidates.push({ flat: curFlat, opStart: lastEmitOpIdx, opEnd: opIdx })
    lastEmittedFlat = curFlat
    lastEmitOpIdx = opIdx
    hadInsertSinceEmit = false
  }

  for (let i = 0; i < sessionOps.length; i++) {
    const o = sessionOps[i]
    if (!o || o.op_type === 'pause' || MARKER_OP_TYPES.has(o.op_type)) continue

    const para = o.para_index ?? 0
    const isNbsp = isNbspSwapDelete(sessionOps, i)

    if (dirtyPara !== null && (para < dirtyPara || Math.abs(para - dirtyPara) > 1) && curFlat !== lastEmittedFlat) {
      emitCandidate(i)
    } else if (o.op_type === 'delete' && !isNbsp && hadInsertSinceEmit && curFlat !== lastEmittedFlat) {
      let runDelLen = 0
      let runHasNewline = false
      for (let j = i; j < sessionOps.length; j++) {
        const nxt = sessionOps[j]
        if (!nxt || nxt.op_type === 'pause' || MARKER_OP_TYPES.has(nxt.op_type)) continue
        if (nxt.op_type !== 'delete') break
        if (isNbspSwapDelete(sessionOps, j)) break
        const txt = nxt.text_content || ''
        runDelLen += nxt.length || txt.length
        if (txt.includes('\n')) runHasNewline = true
        if (runDelLen >= MIN_MID_DELETE_CHARS || runHasNewline) break
      }
      if (runDelLen >= MIN_MID_DELETE_CHARS || runHasNewline) {
        emitCandidate(i)
      }
    }

    const nextFlat = applyFlatOp(curFlat, o)
    if (nextFlat === null) return { mids: [], tailOpStart: 0 }
    curFlat = nextFlat

    if (o.op_type === 'insert' || o.op_type === 'paste') {
      hadInsertSinceEmit = true
      const addedBreaks = ((o.text_content || '').match(/\n/g) || []).length
      dirtyPara = para + addedBreaks
    } else if (o.op_type === 'delete') {
      dirtyPara = para
    }
  }

  const endDisplay = flatToDisplayWithBlocks(curFlat)
  if (Array.isArray(endLines) && !linesEqual(endDisplay.lines, endLines)) {
    return { mids: [], tailOpStart: 0 }
  }

  const filtered = []
  let prevLines = Array.isArray(startLines) ? startLines : startDisplay.lines
  for (const cand of candidates) {
    const disp = flatToDisplayWithBlocks(cand.flat)
    if (linesEqual(disp.lines, prevLines)) continue
    filtered.push({
      lines: disp.lines,
      lineToBlock: disp.lineToBlock,
      lineWordBase: disp.lineWordBase,
      opStart: cand.opStart,
      opEnd: cand.opEnd,
    })
    prevLines = disp.lines
  }

  const finalEndLines = Array.isArray(endLines) ? endLines : endDisplay.lines
  const origStartLines = Array.isArray(startLines) ? startLines : startDisplay.lines
  if (filtered.length && !linesEqual(origStartLines, finalEndLines) && linesEqual(filtered[filtered.length - 1].lines, finalEndLines)) {
    filtered.pop()
  }

  if (!filtered.length) return { mids: [], tailOpStart: 0 }

  if (filtered.length > maxFrames) {
    const downsampled = []
    const step = filtered.length / maxFrames
    let prevOpStart = 0
    for (let k = 0; k < maxFrames; k++) {
      const idx = Math.min(filtered.length - 1, Math.floor(k * step))
      const item = filtered[idx]
      downsampled.push({ ...item, opStart: prevOpStart })
      prevOpStart = item.opEnd
    }
    return { mids: downsampled, tailOpStart: prevOpStart }
  }

  let prevOpStart = 0
  const aligned = filtered.map((item) => {
    const out = { ...item, opStart: prevOpStart }
    prevOpStart = item.opEnd
    return out
  })
  return { mids: aligned, tailOpStart: prevOpStart }
}

// Splice synthetic closing frames for sealed zero-net-change sessions whose start and end
// snapshots were both deduped against their predecessor's prose_hash, when their ops hold
// meaningful in-session edits/deletions that converge back onto the predecessor text.
export function injectSnapshotlessSessions(states, sessions, opsBySession, opts = {}) {
  if (!Array.isArray(states) || !states.length || !Array.isArray(sessions) || !sessions.length || !opsBySession) {
    return Array.isArray(states) ? states : []
  }
  const { deviceFilter = 'all', resolveFocus = null } = opts
  const out = [...states]
  const hasFrame = new Set()
  const latestIdxBySid = new Map()
  for (let i = 0; i < out.length; i++) {
    const sid = out[i]?.session_id
    if (sid) {
      hasFrame.add(sid)
      latestIdxBySid.set(sid, i)
    }
  }
  const sessByHash = new Map()
  for (const s of sessions) {
    if (s?.session_hash) sessByHash.set(s.session_hash, s)
  }

  for (const s of sessions) {
    if (!s?.id || hasFrame.has(s.id) || !s.session_hash) continue
    if (s.focus_mode === 'kamikaze' || s.is_merge || s.is_restore || s.is_find_replace) continue
    if (deviceFilter !== 'all' && s.device_id && s.device_id !== deviceFilter) continue
    const sOps = opsBySession.get(s.id) || []
    if (!sOps.length) continue

    let anchorIdx = -1
    const prevSess = s.previous_session_hash ? sessByHash.get(s.previous_session_hash) : null
    if (prevSess && latestIdxBySid.has(prevSess.id)) {
      anchorIdx = latestIdxBySid.get(prevSess.id)
    } else if (s.device_id) {
      for (let j = out.length - 1; j >= 0; j--) {
        if (out[j]?.device_id === s.device_id) { anchorIdx = j; break }
      }
    }
    if (anchorIdx < 0 && out.length > 0) anchorIdx = out.length - 1
    if (anchorIdx < 0) continue

    const anchor = out[anchorIdx]
    const anchorHtml = anchor?.html || ''
    const anchorLines = cleanProseWithBlocks(anchorHtml).lines
    const { mids } = buildMidSessionFrames(anchorHtml, anchorHtml, sOps, anchorLines, anchorLines)
    if (!mids.length) continue

    const insertAt = anchorIdx + 1
    out.splice(insertAt, 0, {
      html: anchorHtml,
      session_num: s.session_num,
      session_id: s.id,
      kind: 'session',
      label: null,
      device_id: s.device_id || anchor.device_id || null,
      prose_hash: anchor.prose_hash || null,
      isMerge: false,
      isRestore: false,
      restoredFrom: null,
      isFindReplace: false,
      findReplaceMeta: null,
      focus: typeof resolveFocus === 'function' ? resolveFocus(s) : null,
    })
    for (const [sid, idx] of latestIdxBySid) {
      if (idx >= insertAt) latestIdxBySid.set(sid, idx + 1)
    }
    latestIdxBySid.set(s.id, insertAt)
    hasFrame.add(s.id)
  }

  return out
}
