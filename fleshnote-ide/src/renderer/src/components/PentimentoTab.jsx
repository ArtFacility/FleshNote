import { useState, useEffect, useMemo, useRef, useCallback } from 'react'
import { useTranslation } from 'react-i18next'
import { diffParagraphs, inlineChange, cleanProse, cleanProseWithBlocks } from '../utils/proseDiff'
import { FOCUS_THEMES, resolveFocusMeta } from '../utils/focusModeMeta'
import FocusFlagBadge, { FocusCategoryIcon } from './FocusBadge'
import { useKamikazeExplosion, KamikazeParticleLayer } from './focus-modes/KamikazeExplosion'
import {
  replayParents,
  resolveFrameSessionId,
  applyEdits,
  buildCadence,
  buildWpmCadence,
  wordIndexArray,
  insCharFinalPositions,
  buildTransitionWpmKeys,
  buildMidSessionFrames,
  injectSnapshotlessSessions,
  deriveSrcTallies,
  formatReplaySnapshotLabel,
  applyKamikazeReplay,
  applyPasteReplay,
  collectInstantPasteBatch,
  applyPasteBatchToParas,
  computeFindReplaceHighlights,
} from '../utils/pentimentoReplay'

export { replayParents, buildWpmCadence, wordIndexArray, insCharFinalPositions, deriveSrcTallies }

// Continuous effort palette (no watercolor, no hard buckets). Churn slides teal→amber→red;
// night blends toward violet; heat (time) drives the fill intensity.
const CLEAN = [63, 160, 147], REWORK = [217, 151, 63], FOUGHT = [196, 84, 74], NIGHT = [138, 111, 208]
const lerp = (a, b, t) => a + (b - a) * t
const mix = (c1, c2, t) => [Math.round(lerp(c1[0], c2[0], t)), Math.round(lerp(c1[1], c2[1], t)), Math.round(lerp(c1[2], c2[2], t))]
const clamp01 = v => Math.max(0, Math.min(1, v || 0))

function heatColor(p) {
  const c = clamp01(p.churn)
  let base = c < 0.5 ? mix(CLEAN, REWORK, c * 2) : mix(REWORK, FOUGHT, (c - 0.5) * 2)
  const n = clamp01(p.night_ratio)
  if (n > 0) base = mix(base, NIGHT, n * 0.65)
  return { rgb: base.join(','), alpha: Math.min(0.55, 0.05 + clamp01(p.heat) * 0.5) }
}

function htmlToParagraphs(html) {
  try {
    const doc = new DOMParser().parseFromString(html || '', 'text/html')
    const top = Array.from(doc.body.children || [])
    if (top.length > 0) return top.map(b => b.textContent || '')
    return Array.from(doc.body.querySelectorAll('p, h1, h2, h3, h4, h5, h6, blockquote, pre')).map(b => b.textContent || '')
  } catch { return [] }
}

function fmtDuration(ms) {
  const s = Math.round((ms || 0) / 1000)
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60)
  if (h > 0) return `${h}h ${m}m`
  if (m > 0) return `${m}m ${s % 60}s`
  return `${s}s`
}

const countWords = (s) => { const t = (s || '').trim(); return t ? t.split(/\s+/).filter(Boolean).length : 0 }

function renderHighlightedParagraph(text, ranges, className) {
  if (!ranges || !ranges.length) return text
  const parts = []
  let pos = 0
  for (let i = 0; i < ranges.length; i++) {
    const [s, e] = ranges[i]
    if (s > pos) parts.push(text.slice(pos, s))
    if (e > s) parts.push(<span key={i} className={className}>{text.slice(s, e)}</span>)
    pos = Math.max(pos, e)
  }
  if (pos < text.length) parts.push(text.slice(pos))
  return parts
}

// Stable per-device accent color from the device id (multi-device process view).
function deviceColor(id) {
  let h = 0
  for (let i = 0; i < (id || '').length; i++) h = (h * 31 + id.charCodeAt(i)) % 360
  return `hsl(${h}, 55%, 62%)`
}

function deviceLabel(id, currentDevice, t, info) {
  if (id === 'unknown') return t('pentimento.deviceUnknown', 'Unknown device')
  const named = deviceName(info, t)
  if (named) return named
  if (id && id === currentDevice) return t('pentimento.thisDevice', 'This device')
  return t('pentimento.deviceLabel', 'Device {{id}}', { id: (id || '').slice(0, 8) })
}

// Desktop, Desktop 2, Phone, Phone 2: devices are numbered per kind by their first
// session (the backend's device directory: { kind, ordinal }).
function deviceName(info, t) {
  if (!info || !info.ordinal) return null
  const base = info.kind === 'mobile'
    ? t('pentimento.devicePhone', 'Phone')
    : t('pentimento.deviceDesktop', 'Desktop')
  return info.ordinal > 1 ? `${base} ${info.ordinal}` : base
}

export default function PentimentoTab({ projectPath, chapters, projectConfig, activeChapter }) {
  const { t } = useTranslation()
  const [showcase, setShowcase] = useState(false)
  const [showFlptmExport, setShowFlptmExport] = useState(false)
  const chapterId = activeChapter?.id || null

  // Multi-device: a project cloned to (or synced with) another machine carries that
  // device's sessions too — filter the heatmap + replay by the recording device.
  const [deviceFilter, setDeviceFilter] = useState('all')
  const [hudDevice, setHudDevice] = useState(null)
  const [hudDeviceInfo, setHudDeviceInfo] = useState(null)   // { kind, name }

  const [paras, setParas] = useState([])
  const [proseParas, setProseParas] = useState([])
  const [summary, setSummary] = useState(null)
  const [receipts, setReceipts] = useState([])
  const [showSeals, setShowSeals] = useState(false)
  const [copiedSeal, setCopiedSeal] = useState('')
  const [hover, setHover] = useState(null)
  const [loading, setLoading] = useState(false)

  const [simMode, setSimMode] = useState(false)
  const [simLoading, setSimLoading] = useState(false)
  const [simSteps, setSimSteps] = useState([])
  const [isPlaying, setIsPlaying] = useState(false)
  const [speedMultiplier, setSpeedMultiplier] = useState(3)
  const [simParas, setSimParas] = useState([])
  const [currentStepIndex, setCurrentStepIndex] = useState(0)
  const [currentOpCharIndex, setCurrentOpCharIndex] = useState(0)
  const [simWords, setSimWords] = useState(0)
  const [simDeleted, setSimDeleted] = useState(0)
  const [hudSess, setHudSess] = useState('1')
  const [hudFocus, setHudFocus] = useState(null)
  const [eventText, setEventText] = useState('')
  const [eventStep, setEventStep] = useState(null)
  const [caretPara, setCaretPara] = useState(null)
  const [caretOffset, setCaretOffset] = useState(0)
  const [glowState, setGlowState] = useState(null)
  const [kamikazeFlash, setKamikazeFlash] = useState(false)
  const [pasteFlash, setPasteFlash] = useState(false)

  const simTimerRef = useRef(null)
  const activeParaRef = useRef(null)
  const paperRef = useRef(null)
  const caretRef = useRef(null)
  const kamikazeFlashTimerRef = useRef(null)
  const pasteFlashTimerRef = useRef(null)
  const eventStepRef = useRef(null)
  const { particles, spawnExplosion, clearParticles } = useKamikazeExplosion()

  useEffect(() => {
    eventStepRef.current = eventStep
  }, [eventStep])

  const triggerKamikazeFlash = useCallback(() => {
    setKamikazeFlash(true)
    if (kamikazeFlashTimerRef.current) clearTimeout(kamikazeFlashTimerRef.current)
    kamikazeFlashTimerRef.current = setTimeout(() => {
      setKamikazeFlash(false)
      kamikazeFlashTimerRef.current = null
    }, 520)
  }, [])

  const triggerPasteFlash = useCallback(() => {
    setPasteFlash(true)
    if (pasteFlashTimerRef.current) clearTimeout(pasteFlashTimerRef.current)
    pasteFlashTimerRef.current = setTimeout(() => {
      setPasteFlash(false)
      pasteFlashTimerRef.current = null
    }, 480)
  }, [])

  useEffect(() => {
    return () => {
      if (kamikazeFlashTimerRef.current) clearTimeout(kamikazeFlashTimerRef.current)
      if (pasteFlashTimerRef.current) clearTimeout(pasteFlashTimerRef.current)
      clearParticles()
    }
  }, [clearParticles])

  const rebuildTextUpTo = useCallback((stepsList, targetIdx) => {
    let nextParas = []
    let deletedWords = 0
    let lastSessionLabel = '1'
    let lastSessionDevice = null
    let lastDeviceInfo = null
    let lastFocus = null

    const stopIdx = stepsList[targetIdx]?.type === 'session' ? targetIdx + 1 : targetIdx
    for (let i = 0; i < stopIdx && i < stepsList.length; i++) {
      const step = stepsList[i]
      if (step.type === 'session') {
        lastSessionLabel = step.label
        lastSessionDevice = step.deviceId || null
        lastDeviceInfo = step.device || null
        lastFocus = step.focus || null
      } else if (step.type === 'set' || step.type === 'find_replace_glow') {
        nextParas = [...step.paras]
      } else if (step.type === 'edit') {
        if (step.kind === 'add') {
          nextParas.splice(step.index, 0, applyEdits('', step.edits))
        } else if (step.kind === 'mod') {
          nextParas[step.index] = applyEdits(nextParas[step.index] || '', step.edits)
          deletedWords += step.deletedWords || 0
        } else if (step.kind === 'del') {
          nextParas.splice(step.index, 1)
          deletedWords += step.deletedWords || 0
        }
      }
    }

    setSimParas(nextParas)
    setSimDeleted(deletedWords)
    setHudSess(String(lastSessionLabel))
    setHudDevice(lastSessionDevice)
    setHudDeviceInfo(lastDeviceInfo)
    setHudFocus(lastFocus)
    setEventText('')
    setEventStep(null)
    setCaretPara(null)
    setGlowState(null)
    setKamikazeFlash(false)
    setPasteFlash(false)
    clearParticles()
  }, [clearParticles])

  const startSimulation = useCallback(async () => {
    if (!projectPath || !chapterId) return
    setSimLoading(true)
    setIsPlaying(false)
    try {
      const [list, content, opsRes] = await Promise.all([
        window.api.chapterHistoryList({ project_path: projectPath, chapter_id: chapterId }),
        window.api.loadChapterContent(projectPath, chapterId),
        window.api.pentimentoOps({
          project_path: projectPath, chapter_id: chapterId,
          device_id: deviceFilter !== 'all' ? deviceFilter : undefined,
        }).catch(() => ({ ops: [] })),
      ])

      const snaps = list?.snapshots || []
      const sessions = list?.sessions || []
      const directory = list?.devices || {}
      const currentDevice = list?.current_device || null
      const sessionById = new Map(sessions.map(s => [s.id, s]))
      const deviceOf = (devId) => {
        if (!devId) return null
        const info = directory[devId]
        return { kind: info?.kind || 'desktop', name: deviceName(info, t) || deviceLabel(devId, currentDevice, t) }
      }
      // Device filter: keep snapshots recorded by the chosen device (manual pins,
      // which have no session, always stay visible — they belong to the author).
      const visibleSnaps = deviceFilter === 'all'
        ? snaps
        : snaps.filter(s => !s.device_id || s.device_id === deviceFilter)
      // Group captured writing ops by their session for the pacing overlay.
      const opsBySession = new Map()
      for (const o of (opsRes?.ops || [])) {
        if (!opsBySession.has(o.session_id)) opsBySession.set(o.session_id, [])
        opsBySession.get(o.session_id).push(o)
      }
      // Per-word typing-speed traces, keyed by session (recorder `wpm_trace`).
      const wpmBySession = new Map(Object.entries(opsRes?.wpm_by_session || {}))

      // list is newest-first; replay oldest→newest, then the live chapter as the final frame.
      const sortedSnaps = [...visibleSnaps].reverse()
      const states = []
      for (const s of sortedSnaps) {
        const res = await window.api.chapterHistoryPreview({ project_path: projectPath, snapshot_id: s.id })
        const sess = sessionById.get(s.session_id)
        const focusMeta = resolveFocusMeta({
          focus_mode: s.focus_mode || sess?.focus_mode,
          focus_category: s.focus_category || sess?.focus_category,
          focus_goal: s.focus_goal ?? sess?.focus_goal,
          focus_completed: s.focus_completed ?? sess?.focus_completed,
        }, t)
        states.push({
          html: res?.content_html || '', session_num: s.session_num, session_id: s.session_id,
          kind: s.kind, label: s.label,
          device_id: s.device_id || s.snapshot_device_id || null, prose_hash: s.prose_hash,
          isMerge: s.kind === 'merge' || !!sess?.is_merge,
          isRestore: s.kind === 'restore' || !!sess?.is_restore,
          restoredFrom: sess?.restored_from || null,
          isFindReplace: s.kind === 'find_replace' || !!sess?.is_find_replace,
          findReplaceMeta: sess?.find_replace || null,
          focus: focusMeta,
        })
      }
      const statesWithZeroNet = injectSnapshotlessSessions(states, sessions, opsBySession, {
        deviceFilter,
        resolveFocus: (s) => resolveFocusMeta(s, t),
      })
      states.length = 0
      states.push(...statesWithZeroNet)
      const openSess = (deviceFilter === 'all' || deviceFilter === currentDevice)
        ? [...sessions].reverse().find(s => !s.session_hash && (!s.device_id || s.device_id === currentDevice))
        : null
      states.push({
        html: content?.content || '',
        session_num: openSess?.session_num ?? null,
        session_id: openSess?.id || null,
        isLive: true,
        device_id: currentDevice,
        focus: openSess ? resolveFocusMeta(openSess, t) : null,
      })
      const parents = replayParents(states, sessions, currentDevice)
      const effSessionIds = states.map((_, idx) => resolveFrameSessionId(states, parents, idx))

      // A session-start baseline snapshot shares its session_id with the end snapshot
      // that follows it — label it as the session's starting state, not a duplicate.
      const labelFor = (snap, ordinal, isStart) => formatReplaySnapshotLabel(snap, ordinal, isStart, t)
      const isStartFrame = (idx) => {
        const snap = states[idx]
        const next = states[idx + 1]
        return !snap?.isLive && snap?.kind !== 'mid' && next && !next.isLive && effSessionIds[idx] && effSessionIds[idx] === effSessionIds[idx + 1]
      }

      // Per-paragraph provenance tallies per session: para -> { h, p, m } inserted
      // chars by source (human keyboard, paste, machine-assisted).
      const srcTallyBySession = new Map()
      for (const [sid2, ops] of opsBySession) {
        const tally = {}
        for (const o of ops) {
          if (o.op_type !== 'insert' && o.op_type !== 'paste') continue
          const n = (o.text_content || '').length || o.length || 0
          if (!n) continue
          const s = o.source === 'paste' ? 'p' : o.source === 'machine' ? 'm' : 'h'
          const para = o.para_index || 0
          if (!tally[para]) tally[para] = { h: 0, p: 0, m: 0 }
          tally[para][s] += n
        }
        if (Object.keys(tally).length) srcTallyBySession.set(sid2, tally)
      }
      const tallyFor = (sessionId, para) => srcTallyBySession.get(sessionId)?.[para] || null

      const steps = []
      const parasOf = new Map()
      const parasFor = (i) => {
        if (!parasOf.has(i)) parasOf.set(i, cleanProse(states[i].html).split('\n'))
        return parasOf.get(i)
      }
      let lastDevice = null
      const sessionStep = (label, devId, extra = {}) => {
        const device = deviceOf(devId)
        steps.push({
          type: 'session', label, deviceId: devId || null, device,
          deviceChanged: !!devId && !!lastDevice && devId !== lastDevice, ...extra,
        })
        if (devId) lastDevice = devId
      }
      if (states.length > 0) {
        const compileSubTargets = (startParas, subTargets, effSid, sessFocus, isStart, snapHtml) => {
          let cur = [...startParas]
          let pasteBannerShown = false
          let pastedWords = 0
          let focusMetaForStep = isStart ? null : (sessFocus || null)
          const compiled = []

          for (const sub of subTargets) {
            const chunks = diffParagraphs(cur.join('\n'), sub.lines.join('\n'))
            let txSteps = []
            const nextParas = []
            let idx = 0
            for (const ch of chunks) {
              if (ch.type === 'same') { nextParas.push(ch.text); idx++ }
              else if (ch.type === 'mod') {
                const { edits, addedText, removedText } = inlineChange(ch.before, ch.after)
                const blockIdx = sub.lineToBlock[idx] ?? idx
                txSteps.push({ type: 'edit', kind: 'mod', index: idx, edits, deletedWords: countWords(removedText), _added: addedText, _before: ch.before, _tally: tallyFor(effSid, blockIdx) })
                nextParas.push(ch.after); idx++
              } else if (ch.type === 'add') {
                const { edits, addedText } = inlineChange('', ch.text)
                const blockIdx = sub.lineToBlock[idx] ?? idx
                txSteps.push({ type: 'edit', kind: 'add', index: idx, edits, deletedWords: 0, _added: addedText, _tally: tallyFor(effSid, blockIdx) })
                nextParas.push(ch.text); idx++
              } else if (ch.type === 'del') {
                const { edits } = inlineChange(ch.text, '')
                txSteps.push({ type: 'edit', kind: 'del', index: idx, edits, deletedWords: countWords(ch.text) })
              }
            }

            if (!isStart && !sub.isMid && sessFocus?.mode === 'kamikaze') {
              const kami = applyKamikazeReplay(txSteps, sub.opsSlice, cur, sub.lineToBlock)
              txSteps = kami.steps
              if (kami.kamikazeDeletedWords > 0 && focusMetaForStep) {
                focusMetaForStep = { ...focusMetaForStep, kamikazeDeletedWords: kami.kamikazeDeletedWords }
              }
            }

            if (!isStart) {
              const pasted = applyPasteReplay(txSteps, sub.opsSlice)
              txSteps = pasted.steps
              pastedWords += pasted.pastedWords
              if (pasteBannerShown) {
                for (const st of txSteps) {
                  if (st.edits?.length) st.edits = st.edits.filter(e => e.type !== 'paste_banner')
                }
              } else if (txSteps.some(st => st.edits?.some(e => e.type === 'paste_banner'))) {
                pasteBannerShown = true
              }
            }

            const { insRefs, insKeys, addedAll } = buildTransitionWpmKeys(
              snapHtml,
              txSteps,
              nextParas,
              { lines: sub.lines, lineToBlock: sub.lineToBlock, lineWordBase: sub.lineWordBase }
            )
            const cadence = buildWpmCadence(wpmBySession.get(effSid), insKeys, insRefs.length)
              || buildCadence(sub.opsSlice, insRefs.length, addedAll)
            if (cadence) insRefs.forEach((e, k) => { e.delay = cadence[k] })

            for (const st of txSteps) compiled.push(st)
            cur = nextParas
          }

          return { steps: compiled, nextParas: cur, pastedWords, focusMetaForStep }
        }

        const firstParas = parasFor(0)
        const firstIsStart = isStartFrame(0)
        sessionStep(labelFor(states[0], 1, firstIsStart), states[0].device_id,
          { focus: firstIsStart ? null : (states[0].focus || null) })
        steps.push({ type: 'set', paras: firstParas })
        let currentParas = [...firstParas]

        // Zero-net-change single-snapshot session at frame 0
        const firstEffSid = effSessionIds[0]
        if (!firstIsStart && firstEffSid && states[0].kind === 'session' && states[0].focus?.mode !== 'kamikaze') {
          const firstOps = opsBySession.get(firstEffSid) || []
          if (firstOps.length) {
            const mid0 = buildMidSessionFrames(states[0].html, states[0].html, firstOps, firstParas, firstParas)
            if (mid0.mids.length > 0) {
              const firstBlocks = cleanProseWithBlocks(states[0].html)
              const sub0 = [
                ...mid0.mids.map(m => ({
                  lines: m.lines,
                  lineToBlock: m.lineToBlock,
                  lineWordBase: m.lineWordBase,
                  opsSlice: firstOps.slice(m.opStart, m.opEnd),
                  isMid: true,
                })),
                {
                  lines: firstBlocks.lines,
                  lineToBlock: firstBlocks.lineToBlock,
                  lineWordBase: firstBlocks.lineWordBase,
                  opsSlice: firstOps.slice(mid0.tailOpStart),
                  isMid: false,
                },
              ]
              const res0 = compileSubTargets(currentParas, sub0, firstEffSid, states[0].focus, false, states[0].html)
              for (const st of res0.steps) steps.push(st)
              currentParas = res0.nextParas
            }
          }
        }

        for (let i = 1; i < states.length; i++) {
          const snap = states[i]
          // Going back to an older version wasn't written, so nothing is animated: say
          // what happened and jump straight to that text.
          if (snap.isRestore) {
            sessionStep(t('pentimento.restoreStep', 'History recovery'), snap.device_id, {
              restore: true,
              notice: snap.restoredFrom
                ? t('pentimento.restoreNotice', 'Restored the version from {{date}}', {
                    date: new Date(snap.restoredFrom).toLocaleString(undefined, {
                      year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
                    }),
                  })
                : null,
            })
            const restored = parasFor(i)
            steps.push({ type: 'set', paras: [...restored] })
            currentParas = [...restored]
            continue
          }
          if (snap.isFindReplace) {
            const parent = parents[i]
            if (parent >= 0 && parent !== i - 1) {
              const parentParas = parasFor(parent)
              if (parentParas.join('\n') !== currentParas.join('\n')) {
                sessionStep(t('pentimento.branchSwitch', 'From an earlier version'), snap.device_id, { branch: true })
                steps.push({ type: 'set', paras: [...parentParas] })
                currentParas = [...parentParas]
              }
            }
            const afterParas = parasFor(i)
            const meta = snap.findReplaceMeta || {}
            const { beforeHighlights, afterHighlights } = computeFindReplaceHighlights(currentParas, afterParas, meta)
            const frTitle = meta.undone
              ? t('pentimento.findReplaceUndoneStep', 'Find & replace undone')
              : meta.origin === 'entity_rename'
                ? t('pentimento.entityRenameStep', 'Entity renamed')
                : t('pentimento.findReplaceStep', 'Find & replaced')
            const countSuffix = meta.count > 0 ? ` (${meta.count})` : ''
            const notice = meta.query
              ? `"${meta.query}" → "${meta.replacement ?? ''}"${countSuffix}`
              : null
            sessionStep(frTitle, snap.device_id, { findReplace: true, notice, meta })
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
              paras: [...afterParas],
              highlights: afterHighlights,
              banner: notice ? `${frTitle} · ${notice}` : frTitle,
              meta,
            })
            currentParas = [...afterParas]
            continue
          }
          const targetBlocks = cleanProseWithBlocks(snap.html)
          const targetProse = targetBlocks.text
          const effSid = effSessionIds[i]
          const effSess = effSid ? sessionById.get(effSid) : null
          const sessFocus = snap.focus || (effSess ? resolveFocusMeta(effSess, t) : null)
          const sessOps = opsBySession.get(effSid) || []
          const isStart = isStartFrame(i)
          const hasKamikazeWipes = !isStart
            && sessFocus?.mode === 'kamikaze'
            && sessOps.some(o => o.op_type === 'delete' && o.source === 'machine' && (o.text_content || '').trim())
          if (!effSid && !snap.isMerge && currentParas.join('\n') === targetProse) {
            continue
          }
          // Play this frame from the frame it was written from. When that isn't what's
          // on screen (another device was writing in parallel), switch copies first.
          const parent = parents[i]
          if (parent >= 0 && parent !== i - 1) {
            const parentParas = parasFor(parent)
            if (parentParas.join('\n') !== currentParas.join('\n')) {
              sessionStep(t('pentimento.branchSwitch', 'From an earlier version'), snap.device_id, { branch: true })
              steps.push({ type: 'set', paras: [...parentParas] })
              currentParas = [...parentParas]
            }
          }

          const parentHtml = parent >= 0 ? (states[parent]?.html || '') : ''
          const midInfo = (!isStart && effSid && !snap.isMerge && sessFocus?.mode !== 'kamikaze' && sessOps.length > 0)
            ? buildMidSessionFrames(parentHtml, snap.html, sessOps, currentParas, targetBlocks.lines)
            : { mids: [], tailOpStart: 0 }

          if (snap.isLive && !hasKamikazeWipes && currentParas.join('\n') === targetProse && midInfo.mids.length === 0) {
            continue
          }

          const subTargets = [
            ...midInfo.mids.map(m => ({
              lines: m.lines,
              lineToBlock: m.lineToBlock,
              lineWordBase: m.lineWordBase,
              opsSlice: sessOps.slice(m.opStart, m.opEnd),
              isMid: true,
            })),
            {
              lines: targetBlocks.lines,
              lineToBlock: targetBlocks.lineToBlock,
              lineWordBase: targetBlocks.lineWordBase,
              opsSlice: midInfo.mids.length ? sessOps.slice(midInfo.tailOpStart) : sessOps,
              isMid: false,
            },
          ]

          const res = compileSubTargets(currentParas, subTargets, effSid, sessFocus, isStart, snap.html)
          sessionStep(labelFor(snap, i + 1, isStart), snap.device_id,
            { merge: !!snap.isMerge, focus: res.focusMetaForStep, pastedWords: res.pastedWords })
          for (const st of res.steps) steps.push(st)
          currentParas = res.nextParas
        }
      }

      setSimSteps(steps)
      setCurrentStepIndex(0)
      setCurrentOpCharIndex(0)
      setSimDeleted(0)
      setHudFocus(null)
      setEventText('')
      setEventStep(null)
      setCaretPara(null)
      setCaretOffset(0)
      setGlowState(null)
      setSimMode(true)

      setTimeout(() => {
        setIsPlaying(true)
      }, 300)
    } catch (err) {
      console.error('Failed to load history simulation:', err)
    } finally {
      setSimLoading(false)
    }
  }, [projectPath, chapterId, deviceFilter, t])

  const handleDeviceChange = useCallback((id) => {
    setDeviceFilter(id)
    // a filter change invalidates the running replay — exit to the heatmap view
    setSimMode(false)
    setSimSteps([])
    setSimParas([])
  }, [])

  const exitSimulation = useCallback(() => {
    setIsPlaying(false)
    setSimMode(false)
    setSimSteps([])
    setSimParas([])
    setGlowState(null)
    setKamikazeFlash(false)
    setPasteFlash(false)
    clearParticles()
  }, [clearParticles])

  const restartSimulation = useCallback(() => {
    setIsPlaying(false)
    setCurrentStepIndex(0)
    setCurrentOpCharIndex(0)
    setSimParas([])
    setSimDeleted(0)
    setHudSess('1')
    setHudDevice(null)
    setHudDeviceInfo(null)
    setHudFocus(null)
    setEventText('')
    setEventStep(null)
    setCaretPara(null)
    setCaretOffset(0)
    setGlowState(null)
    setKamikazeFlash(false)
    setPasteFlash(false)
    clearParticles()

    setTimeout(() => {
      setIsPlaying(true)
    }, 100)
  }, [clearParticles])

  const togglePlay = useCallback(() => {
    setIsPlaying(prev => !prev)
  }, [])

  // Timeline ticks where writing moves to another device, merges, restores, find-and-replaces, or enters Focus Mode.
  const deviceMarks = useMemo(() => {
    if (!simSteps || !simSteps.length) return []
    return simSteps.map((st, index) => ({ st, index }))
      .filter(({ st }) => st.type === 'session' && (st.deviceChanged || st.branch || st.merge || st.restore || st.findReplace || st.focus || st.pastedWords > 0))
      .map(({ st, index }) => {
        const focusDesc = st.focus
          ? `${st.focus.modeLabel} (${st.focus.categoryLabel})${st.focus.goal ? ` · ${st.focus.goal}w` : ''}`
          : null
        const pasteDesc = st.pastedWords > 0
          ? t('pentimento.pastedWords', 'Pasted · {{n}} words', { n: st.pastedWords })
          : null
        return {
          index,
          percent: (index / simSteps.length) * 100,
          isFocus: !!st.focus,
          color: st.restore
            ? 'var(--accent-amber)'
            : st.findReplace
              ? 'var(--accent-blue, #4ea1d3)'
              : st.merge
                ? 'var(--accent-purple)'
                : st.focus
                  ? st.focus.theme.tick
                  : st.pastedWords > 0
                    ? 'var(--accent-blue, #4ea1d3)'
                    : deviceColor(st.deviceId),
          title: [st.device?.name, st.label, st.notice, focusDesc, pasteDesc].filter(Boolean).join(' · '),
        }
      })
  }, [simSteps, t])

  const hasFocusMarks = useMemo(() => deviceMarks.some(m => m.isFocus), [deviceMarks])

  const progressPercent = useMemo(() => {
    if (!simSteps || simSteps.length === 0) return 0
    return (currentStepIndex / simSteps.length) * 100
  }, [currentStepIndex, simSteps])

  // Provenance runes (see deriveSrcTallies).
  const srcTallies = useMemo(
    () => deriveSrcTallies(simSteps, currentStepIndex),
    [simSteps, currentStepIndex])

  const renderSrcRunes = (tally) => {
    if (!tally) return null
    const total = tally.h + tally.p + tally.m
    if (!total) return null
    const defs = [
      { key: 'h', glyph: '\u{10C80}', color: 'var(--accent-amber)', label: t('pentimento.srcHuman', 'Typed') },
      { key: 'p', glyph: '\u{10C82}', color: 'var(--accent-blue)', label: t('pentimento.srcPaste', 'Pasted') },
      { key: 'm', glyph: '\u{10C85}', color: 'var(--accent-purple)', label: t('pentimento.srcMachine', 'Assisted') },
    ].filter(d => tally[d.key] > 0)
    if (!defs.length) return null
    const dom = Math.max(...defs.map(d => tally[d.key]))
    return (
      <span
        style={{
          position: 'absolute', insetInlineEnd: -8, top: '50%',
          transform: 'translateY(-50%)', display: 'inline-flex', gap: 4,
        }}
      >
        {defs.map(d => (
          <span
            key={d.key}
            title={`${d.label} — ${Math.round((tally[d.key] / total) * 100)}%`}
            style={{
              fontFamily: 'var(--font-runes)', fontSize: 13, lineHeight: 1,
              color: d.color, opacity: tally[d.key] === dom ? 0.9 : 0.45,
            }}
          >
            {d.glyph}
          </span>
        ))}
      </span>
    )
  }

  const handleTimelineScrub = useCallback((e) => {
    if (!simSteps || simSteps.length === 0) return
    const rect = e.currentTarget.getBoundingClientRect()
    const clickX = e.clientX - rect.left
    const percent = Math.max(0, Math.min(100, (clickX / rect.width) * 100))
    const targetIdx = Math.floor((percent / 100) * simSteps.length)
    
    setCurrentStepIndex(targetIdx)
    setCurrentOpCharIndex(0)
    rebuildTextUpTo(simSteps, targetIdx)
  }, [simSteps, rebuildTextUpTo])

  useEffect(() => {
    const text = simParas.join(' ').trim()
    const words = text ? text.split(/\s+/).filter(Boolean).length : 0
    setSimWords(words)
  }, [simParas])

  // Keep the manuscript scrolled to wherever the edit is happening — the writing
  // jumps around across paragraphs, so follow the caret automatically.
  useEffect(() => {
    if (caretPara != null && activeParaRef.current) {
      activeParaRef.current.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    }
  }, [caretPara])

  useEffect(() => {
    if (simTimerRef.current) clearTimeout(simTimerRef.current)
    if (!isPlaying || !simSteps || simSteps.length === 0 || currentStepIndex >= simSteps.length) {
      setKamikazeFlash(false)
      setPasteFlash(false)
      if (currentStepIndex >= simSteps.length && simSteps.length > 0) {
        setIsPlaying(false)
      }
      return
    }

    const step = simSteps[currentStepIndex]

    if (step.type === 'session') {
      const f = step.focus
      const focusBanner = f
        ? `${step.label} · ${f.modeLabel} (${f.categoryLabel})${f.goal ? ` · ${f.goal}w` : ''}${f.completed ? ' ✓' : ''}`
        : null
      setEventText((step.restore || step.findReplace)
        ? [step.label, step.notice].filter(Boolean).join(' · ')
        : focusBanner
          ? (step.device && (step.deviceChanged || step.branch || step.merge) ? `${step.device.name} · ${focusBanner}` : focusBanner)
          : step.device && (step.deviceChanged || step.branch || step.merge)
            ? `${step.device.name} · ${step.label}` : step.label)
      setEventStep(step)
      eventStepRef.current = step
      setHudSess(step.label)
      setHudDevice(step.deviceId || null)
      setHudDeviceInfo(step.device || null)
      setHudFocus(f || null)
      setCaretPara(null)
      setGlowState(null)
      const waitMs = step.findReplace
        ? Math.max(180, 350 / speedMultiplier)
        : (step.restore ? 2500 : f ? 1250 : 1000) / speedMultiplier
      simTimerRef.current = setTimeout(() => {
        if (!step.findReplace) {
          setEventText('')
          eventStepRef.current = null
          setEventStep(null)
        }
        setCurrentStepIndex(prev => prev + 1)
        setCurrentOpCharIndex(0)
      }, waitMs)
      return () => {
        if (simTimerRef.current) clearTimeout(simTimerRef.current)
      }
    }

    if (step.type === 'find_replace_glow') {
      setSimParas([...step.paras])
      setCaretPara(null)
      setGlowState({ phase: step.phase, highlights: step.highlights })
      if (step.banner) {
        setEventText(step.banner)
        const frStep = { findReplace: true, meta: step.meta }
        eventStepRef.current = frStep
        setEventStep(frStep)
      }
      const holdMs = step.phase === 'before'
        ? Math.max(250, 900 / speedMultiplier)
        : Math.max(300, 1150 / speedMultiplier)
      simTimerRef.current = setTimeout(() => {
        if (step.phase === 'after') {
          setGlowState(null)
          setEventText('')
          eventStepRef.current = null
          setEventStep(null)
        }
        setCurrentStepIndex(prev => prev + 1)
        setCurrentOpCharIndex(0)
      }, holdMs)
      return () => {
        if (simTimerRef.current) clearTimeout(simTimerRef.current)
      }
    }

    if (step.type === 'set') {
      setSimParas([...step.paras])
      setCaretPara(null)
      setGlowState(null)
      setCurrentStepIndex(prev => prev + 1)
      setCurrentOpCharIndex(0)
      return
    }

    // edit step (add / mod / del) — walk atomic char edits in place
    const edits = step.edits || []
    const k = currentOpCharIndex

    if (k >= edits.length) {
      simTimerRef.current = setTimeout(() => {
        if (step.kind === 'add' && edits.length === 0) {
          setSimParas(prev => { const next = [...prev]; next.splice(step.index, 0, ''); return next })
        } else if (step.kind === 'del') {
          setSimParas(prev => { const next = [...prev]; next.splice(step.index, 1); return next })
        }
        if (step.deletedWords) setSimDeleted(prev => prev + step.deletedWords)
        if (eventStepRef.current?.kamikazeBanner || eventStepRef.current?.pasteBanner) {
          setEventText('')
          eventStepRef.current = null
          setEventStep(null)
        }
        setCaretPara(null)
        setCurrentStepIndex(prev => prev + 1)
        setCurrentOpCharIndex(0)
      }, 60 / speedMultiplier)
      return
    }

    const e = edits[k]
    const isFirstMutatingEdit = !edits.slice(0, k).some(
      x => x.type === 'ins' || x.type === 'del' || x.type === 'paste_ins' || x.type === 'kamikaze_del'
    )
    if (e.type === 'paste_banner') {
      const delay = Math.max(320, (e.delay ?? 750) / speedMultiplier)
      triggerPasteFlash()
      setEventText(t('pentimento.pastedWords', 'Pasted · {{n}} words', { n: e.wordCount || 0 }))
      const nextBanner = { pasteBanner: true }
      eventStepRef.current = nextBanner
      setEventStep(nextBanner)
      simTimerRef.current = setTimeout(() => {
        setCurrentOpCharIndex(prev => prev + 1)
      }, delay)
      return () => {
        if (simTimerRef.current) clearTimeout(simTimerRef.current)
      }
    }

    if (e.type === 'paste_ins') {
      const batch = collectInstantPasteBatch(simSteps, currentStepIndex, k)
      if (batch) {
        simTimerRef.current = setTimeout(() => {
          triggerPasteFlash()
          setSimParas(prev => applyPasteBatchToParas(prev, batch.steps).nextParas)
          const lastStep = batch.steps[batch.steps.length - 1]
          const lastPaste = [...(lastStep?.edits || [])].reverse().find(x => x.type === 'paste_ins')
          setCaretPara(lastStep?.index ?? step.index)
          setCaretOffset(lastPaste ? lastPaste.pos + (lastPaste.text || '').length : 0)
          if (eventStepRef.current?.pasteBanner) {
            setEventText('')
            eventStepRef.current = null
            setEventStep(null)
          }
          setCurrentStepIndex(batch.endIndex)
          setCurrentOpCharIndex(0)
        }, 16)
        return () => {
          if (simTimerRef.current) clearTimeout(simTimerRef.current)
        }
      }
      const delay = Math.max(6, (e.delay ?? 30) / speedMultiplier)
      simTimerRef.current = setTimeout(() => {
        triggerPasteFlash()
        setSimParas(prev => {
          const next = [...prev]
          let cur
          if (step.kind === 'add' && isFirstMutatingEdit) { next.splice(step.index, 0, ''); cur = '' }
          else if (step.kind === 'add' && next[step.index] === undefined) { next.splice(step.index, 0, ''); cur = '' }
          else cur = next[step.index] || ''
          next[step.index] = cur.slice(0, e.pos) + e.text + cur.slice(e.pos)
          return next
        })
        setCaretPara(step.index)
        setCaretOffset(e.pos + (e.text || '').length)
        setCurrentOpCharIndex(prev => prev + 1)
      }, delay)
      return () => {
        if (simTimerRef.current) clearTimeout(simTimerRef.current)
      }
    }
    if (e.type === 'kamikaze_warn') {
      const delay = Math.max(80, (e.delay ?? 420) / speedMultiplier)
      const nextEdit = edits[k + 1]
      if (nextEdit?.type === 'kamikaze_del') {
        setCaretPara(step.index)
        setCaretOffset(nextEdit.pos + nextEdit.length)
      }
      triggerKamikazeFlash()
      setEventText(t('pentimento.kamikazeEating', 'Kamikaze · deleting idle words'))
      const kamiBanner = { focus: { category: 'punishing' }, kamikazeBanner: true }
      eventStepRef.current = kamiBanner
      setEventStep(kamiBanner)
      simTimerRef.current = setTimeout(() => {
        setCurrentOpCharIndex(prev => prev + 1)
      }, delay)
      return () => {
        if (simTimerRef.current) clearTimeout(simTimerRef.current)
      }
    }

    if (e.type === 'kamikaze_del') {
      const delay = Math.max(30, (e.delay ?? 320) / speedMultiplier)
      simTimerRef.current = setTimeout(() => {
        let x = window.innerWidth / 2
        let y = window.innerHeight / 2
        const caretRect = caretRef.current?.getBoundingClientRect?.()
        if (caretRect && (caretRect.width > 0 || caretRect.height > 0)) {
          x = caretRect.left
          y = caretRect.top + caretRect.height * 0.4
        } else {
          const paraRect = activeParaRef.current?.getBoundingClientRect?.() || paperRef.current?.getBoundingClientRect?.()
          if (paraRect) {
            x = paraRect.left + Math.min(paraRect.width * 0.5, 220)
            y = paraRect.top + 20
          }
        }
        spawnExplosion(x, y, e.word)
        triggerKamikazeFlash()
        setSimParas(prev => {
          const next = [...prev]
          const cur = next[step.index] || ''
          next[step.index] = cur.slice(0, e.pos) + cur.slice(e.pos + e.length)
          return next
        })
        setCaretPara(step.index)
        setCaretOffset(e.pos)
        setCurrentOpCharIndex(prev => prev + 1)
      }, delay)
      return () => {
        if (simTimerRef.current) clearTimeout(simTimerRef.current)
      }
    }

    const base = e.delay != null ? e.delay : (e.type === 'ins' ? 42 : 22)
    const delay = Math.max(1, base / speedMultiplier)

    simTimerRef.current = setTimeout(() => {
      setSimParas(prev => {
        const next = [...prev]
        let cur
        if (step.kind === 'add' && isFirstMutatingEdit) { next.splice(step.index, 0, ''); cur = '' }
        else if (step.kind === 'add' && next[step.index] === undefined) { next.splice(step.index, 0, ''); cur = '' }
        else cur = next[step.index] || ''
        if (e.type === 'ins') next[step.index] = cur.slice(0, e.pos) + e.ch + cur.slice(e.pos)
        else next[step.index] = cur.slice(0, e.pos) + cur.slice(e.pos + 1)
        return next
      })
      setCaretPara(step.index)
      setCaretOffset(e.type === 'ins' ? e.pos + 1 : e.pos)
      setCurrentOpCharIndex(prev => prev + 1)
    }, delay)

    return () => {
      if (simTimerRef.current) clearTimeout(simTimerRef.current)
    }
  }, [isPlaying, currentStepIndex, currentOpCharIndex, simSteps, speedMultiplier, spawnExplosion, triggerKamikazeFlash, triggerPasteFlash, t])

  useEffect(() => {
    if (!projectPath) return
    window.api.pentimentoSummary({ project_path: projectPath }).then(setSummary).catch(() => setSummary(null))
    window.api.pentimentoReceipts?.({ project_path: projectPath })
      .then((res) => setReceipts(Array.isArray(res?.receipts) ? res.receipts : []))
      .catch(() => setReceipts([]))
  }, [projectPath])

  useEffect(() => {
    if (!projectPath || !chapterId) { setParas([]); setProseParas([]); return }
    let cancelled = false
    setLoading(true); setHover(null)
    Promise.all([
      window.api.pentimentoHeatmap({
        project_path: projectPath, chapter_id: chapterId,
        device_id: deviceFilter !== 'all' ? deviceFilter : undefined,
      }),
      window.api.loadChapterContent(projectPath, chapterId),
    ]).then(([hm, content]) => {
      if (cancelled) return
      setParas(hm?.paragraphs || [])
      setProseParas(htmlToParagraphs(content?.content))
    }).catch(() => { if (!cancelled) { setParas([]); setProseParas([]) } })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [projectPath, chapterId, deviceFilter])

  const byIndex = useMemo(() => new Map(paras.map(p => [p.para_index, p])), [paras])
  const hasData = paras.some(p => p.time_ms > 0)
  const hovered = hover != null ? byIndex.get(hover) : null
  const S = summary || {}

  const activeFocusTheme = simMode && hudFocus ? hudFocus.theme : null
  const bannerStyle = useMemo(() => {
    if (eventStep?.restore) {
      return { background: 'rgba(217, 151, 63, 0.16)', border: '1px solid rgba(217, 151, 63, 0.45)', color: '#ebc078' }
    }
    if (eventStep?.findReplace || eventStep?.pasteBanner) {
      return { background: 'rgba(78, 161, 211, 0.16)', border: '1px solid rgba(78, 161, 211, 0.48)', color: '#8ad0f7' }
    }
    if (eventStep?.focus?.theme) {
      const th = eventStep.focus.theme
      return { background: th.badgeBg, border: `1px solid ${th.badgeBorder}`, color: th.badgeText }
    }
    if (eventStep?.merge || eventStep?.branch) {
      return { background: 'rgba(138, 111, 208, 0.15)', border: '1px solid rgba(138, 111, 208, 0.4)', color: '#b49ae6' }
    }
    return { background: 'rgba(20, 24, 34, 0.85)', border: '1px solid var(--border-subtle)', color: 'var(--text-secondary)' }
  }, [eventStep])

  return (
    <div style={{
      display: 'flex',
      gap: 20,
      padding: 24,
      height: '100%',
      boxSizing: 'border-box',
      background: activeFocusTheme ? activeFocusTheme.stageBg : undefined,
      transition: 'background 0.55s ease',
    }}>
      <style>{`
        @keyframes blink {
          50% { opacity: 0; }
        }
        @keyframes fadeIn {
          from { opacity: 0; transform: translateY(-4px); }
          to { opacity: 1; transform: translateY(0); }
        }
        @keyframes pentiGlowOld {
          0%, 100% { box-shadow: 0 0 0 1px rgba(217, 151, 63, 0.45), 0 0 12px rgba(217, 151, 63, 0.3); }
          50% { box-shadow: 0 0 0 1px rgba(217, 151, 63, 0.85), 0 0 18px rgba(217, 151, 63, 0.55); }
        }
        @keyframes pentiGlowNew {
          0% { box-shadow: 0 0 0 2px rgba(78, 161, 211, 0.9), 0 0 22px rgba(78, 161, 211, 0.65); background: rgba(78, 161, 211, 0.35); }
          100% { box-shadow: 0 0 0 1px rgba(78, 161, 211, 0.45), 0 0 10px rgba(78, 161, 211, 0.25); background: rgba(78, 161, 211, 0.2); }
        }
        .penti-fr-glow-old {
          background: rgba(217, 151, 63, 0.25);
          color: #f6d58f;
          border-radius: 2px;
          padding: 0 2px;
          animation: pentiGlowOld 0.8s ease-in-out infinite;
        }
        .penti-fr-glow-new {
          background: rgba(78, 161, 211, 0.22);
          color: #b7e4ff;
          border-radius: 2px;
          padding: 0 2px;
          animation: pentiGlowNew 0.9s ease-out forwards;
        }
      `}</style>

      {/* Loading Overlay */}
      {simLoading && (
        <div className="settings-modal-overlay" style={{ zIndex: 10001 }}>
          <div style={{ background: 'var(--bg-surface)', border: '1px solid var(--border-subtle)', borderRadius: 4, padding: 24, textAlign: 'center', width: 260 }}>
            <div style={{ color: 'var(--accent-amber)', fontFamily: 'var(--font-mono)', fontSize: 13, marginBottom: 12 }}>
              {t('pentimento.compiling', 'COMPILING LOGS…')}
            </div>
            <div style={{ color: 'var(--text-secondary)', fontSize: 12 }}>
              {t('pentimento.simPrep', 'Preparing writing simulation...')}
            </div>
          </div>
        </div>
      )}

      {simMode ? (
        <>
          {/* Left: Simulation paper screen */}
          <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 16, flexWrap: 'wrap' }}>
              <div style={{ fontFamily: 'var(--font-serif)', fontSize: 17, color: 'var(--text-primary)' }}>
                {activeChapter ? activeChapter.title : ''} ({t('pentimento.replay', 'Replay')})
              </div>
              <DeviceFilterChips summary={summary} deviceFilter={deviceFilter} onChange={handleDeviceChange} />
              <span style={{ flex: 1 }} />
              {hudFocus && <FocusFlagBadge focus={hudFocus} />}
              <span style={{ fontSize: 11, fontFamily: 'var(--font-mono)', color: 'var(--text-secondary)', background: 'var(--bg-surface)', padding: '4px 8px', borderRadius: 4, display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <DeviceDot deviceId={deviceFilter !== 'all' ? deviceFilter : hudDevice} />
                {hudDeviceInfo && <DeviceIcon kind={hudDeviceInfo.kind} title={hudDeviceInfo.name} />}
                {hudDeviceInfo && <span>{hudDeviceInfo.name}</span>}
                {hudSess}
              </span>
            </div>

            <div ref={paperRef} style={{
              flex: 1,
              overflowY: 'auto',
              background: activeFocusTheme ? activeFocusTheme.paperBg : 'var(--bg-surface)',
              border: `1px solid ${kamikazeFlash
                ? 'rgba(255, 68, 68, 0.75)'
                : pasteFlash
                  ? 'rgba(78, 161, 211, 0.72)'
                  : (activeFocusTheme ? activeFocusTheme.paperBorder : 'var(--border-subtle)')}`,
              boxShadow: kamikazeFlash
                ? 'inset 0 0 110px rgba(255, 40, 40, 0.35)'
                : pasteFlash
                  ? 'inset 0 0 90px rgba(78, 161, 211, 0.25)'
                  : (activeFocusTheme ? activeFocusTheme.paperGlow : 'none'),
              transition: 'background 0.55s ease, border-color 0.25s ease, box-shadow 0.25s ease',
              borderRadius: 4,
              padding: 24,
              fontFamily: 'var(--font-serif)',
              fontSize: 16,
              lineHeight: 1.8,
              color: 'var(--text-primary)',
              position: 'relative',
              whiteSpace: 'pre-wrap',
            }}>
              {activeFocusTheme && (
                <div style={{
                  position: 'sticky',
                  top: -24,
                  margin: '-24px -24px 20px -24px',
                  height: 2,
                  background: activeFocusTheme.accent,
                  opacity: 0.7,
                  pointerEvents: 'none',
                }} />
              )}
              {eventText && (
                <div style={{
                  position: 'absolute',
                  top: 16,
                  right: 16,
                  background: bannerStyle.background,
                  border: bannerStyle.border,
                  color: bannerStyle.color,
                  fontFamily: 'var(--font-mono)',
                  fontSize: 11,
                  padding: '6px 12px',
                  borderRadius: 4,
                  zIndex: 5,
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                  animation: 'fadeIn 0.2s ease',
                }}>
                  {eventStep?.focus && <FocusCategoryIcon category={eventStep.focus.category} size={12} />}
                  {eventText}
                </div>
              )}

              {simParas.map((paraText, idx) => {
                const caret = (
                  <span ref={caretRef} style={{
                    display: 'inline-block',
                    width: 2,
                    height: '1.15em',
                    background: 'var(--accent-amber)',
                    verticalAlign: '-2px',
                    margin: '0 1px',
                    animation: isPlaying ? 'none' : 'blink 1s steps(1) infinite',
                  }} />
                )
                const runes = renderSrcRunes(srcTallies[idx])
                const glowRanges = glowState?.highlights?.get(idx)
                const glowClass = glowState?.phase === 'before' ? 'penti-fr-glow-old' : 'penti-fr-glow-new'
                if (caretPara === idx) {
                  const off = Math.max(0, Math.min(caretOffset, paraText.length))
                  return (
                    <p key={idx} ref={activeParaRef} style={{ position: 'relative', marginBottom: 12 }}>
                      {paraText.slice(0, off)}{caret}{paraText.slice(off)}
                      {runes}
                    </p>
                  )
                }
                return (
                  <p key={idx} style={{ position: 'relative', marginBottom: 12 }}>
                    {glowRanges
                      ? renderHighlightedParagraph(paraText, glowRanges, glowClass)
                      : (paraText || <span style={{ opacity: 0.3 }}>·</span>)}
                    {/* idle caret trails the last paragraph when nothing is being typed */}
                    {caretPara === null && idx === simParas.length - 1 ? caret : null}
                    {runes}
                  </p>
                )
              })}
            </div>
          </div>

          {/* Right: Simulation controls */}
          <div style={{ width: 300, flexShrink: 0, display: 'flex', flexDirection: 'column', gap: 16 }}>
            <div style={{ background: 'var(--bg-surface)', border: '1px solid var(--border-subtle)', borderRadius: 4, padding: 16 }}>
              <SectionLabel>{t('pentimento.simStats', 'Live Stats')}</SectionLabel>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px 12px' }}>
                <Stat label={t('pentimento.wordsWritten', 'words written')} value={simWords} />
                <Stat label={t('pentimento.wordsDeleted', 'words deleted')} value={simDeleted} />
              </div>
              {hudFocus && (
                <div style={{
                  marginTop: 12,
                  padding: '8px 10px',
                  borderRadius: 4,
                  background: hudFocus.theme.badgeBg,
                  border: `1px solid ${hudFocus.theme.badgeBorder}`,
                  color: hudFocus.theme.badgeText,
                  fontFamily: 'var(--font-mono)',
                  fontSize: 11,
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                }}>
                  <FocusCategoryIcon category={hudFocus.category} size={13} />
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontWeight: 600 }}>{hudFocus.modeLabel} · {hudFocus.categoryLabel}</div>
                    <div style={{ fontSize: 10, opacity: 0.82, marginTop: 2 }}>
                      {hudFocus.goal ? `${hudFocus.goal} ${t('history.words', 'words')} · ` : ''}
                      {hudFocus.completed
                        ? t('pentimento.focusCompleted', 'Completed')
                        : t('pentimento.focusUnfinished', 'Exited early')}
                      {hudFocus.kamikazeDeletedWords > 0
                        ? ` · ${hudFocus.kamikazeDeletedWords} ${t('pentimento.kamikazeEaten', 'eaten by Kamikaze')}`
                        : ''}
                    </div>
                  </div>
                </div>
              )}
            </div>

            <div style={{ background: 'var(--bg-surface)', border: '1px solid var(--border-subtle)', borderRadius: 4, padding: 16, display: 'flex', flexDirection: 'column', gap: 16 }}>
              <SectionLabel>{t('pentimento.simControls', 'Playback Controls')}</SectionLabel>

              <button onClick={togglePlay}
                style={{ width: '100%', padding: '9px 12px', background: 'var(--accent-amber)', color: '#1a1508', border: 'none', borderRadius: 4, fontFamily: 'var(--font-mono)', fontSize: 12, fontWeight: 600, letterSpacing: '.04em', cursor: 'pointer' }}>
                {isPlaying ? '⏸ ' + t('pentimento.pause', 'Pause') : '▶ ' + t('pentimento.play', 'Play')}
              </button>

              <button onClick={restartSimulation}
                style={{ width: '100%', padding: '9px 12px', background: 'transparent', border: '1px solid var(--border-subtle)', color: 'var(--text-secondary)', borderRadius: 4, fontFamily: 'var(--font-mono)', fontSize: 12, fontWeight: 600, letterSpacing: '.04em', cursor: 'pointer' }}>
                {t('pentimento.restart', 'Restart')}
              </button>

              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 6 }}>
                  <span style={{ fontFamily: 'var(--font-mono)', fontSize: 10, color: 'var(--text-secondary)' }}>{t('pentimento.speed', 'Speed')}</span>
                  <span style={{ fontFamily: 'var(--font-mono)', fontSize: 10, color: 'var(--accent-amber)' }}>{speedMultiplier}x</span>
                </div>
                <input type="range" min="1" max="100" value={speedMultiplier} onChange={(e) => setSpeedMultiplier(parseInt(e.target.value))}
                  style={{ width: '100%', cursor: 'pointer', accentColor: 'var(--accent-amber)' }} />
              </div>

              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 6 }}>
                  <span style={{ fontFamily: 'var(--font-mono)', fontSize: 10, color: 'var(--text-secondary)' }}>{t('pentimento.timeline', 'Timeline')}</span>
                  <span style={{ fontFamily: 'var(--font-mono)', fontSize: 10, color: 'var(--text-secondary)' }}>
                    {Math.round(progressPercent)}%
                  </span>
                </div>
                <div style={{ height: 6, background: 'var(--line-soft, #1b2030)', borderRadius: 3, position: 'relative', overflow: 'hidden', cursor: 'pointer' }} onClick={handleTimelineScrub}>
                  <div style={{ position: 'absolute', top: 0, left: 0, bottom: 0, background: 'var(--accent-amber)', width: `${progressPercent}%`, transition: 'width 0.1s linear' }} />
                  {deviceMarks.map(m => (
                    <span key={m.index} title={m.title}
                      style={{ position: 'absolute', top: 0, bottom: 0, width: m.isFocus ? 3 : 2, left: `${m.percent}%`, background: m.color }} />
                  ))}
                </div>
                {hasFocusMarks && (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px 10px', marginTop: 8, fontSize: 9, fontFamily: 'var(--font-mono)', color: 'var(--text-tertiary)' }}>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                      <span style={{ width: 6, height: 6, borderRadius: 1, background: FOCUS_THEMES.rewarding.tick }} />
                      {t('pentimento.focusRewarding', 'Rewarding')}
                    </span>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                      <span style={{ width: 6, height: 6, borderRadius: 1, background: FOCUS_THEMES.punishing.tick }} />
                      {t('pentimento.focusPunishing', 'Punishing')}
                    </span>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                      <span style={{ width: 6, height: 6, borderRadius: 1, background: FOCUS_THEMES.neutral.tick }} />
                      {t('pentimento.focusNeutral', 'Standard Focus')}
                    </span>
                  </div>
                )}
              </div>

              <button onClick={exitSimulation}
                style={{ marginTop: 8, width: '100%', padding: '9px 12px', background: 'rgba(196, 84, 74, 0.15)', border: '1px solid rgba(196, 84, 74, 0.4)', color: '#c4544a', borderRadius: 4, fontFamily: 'var(--font-mono)', fontSize: 12, fontWeight: 600, letterSpacing: '.04em', cursor: 'pointer' }}>
                {t('pentimento.exitSim', 'Exit Simulation')}
              </button>
            </div>
          </div>
        </>
      ) : (
        <>
          {/* Left: painted manuscript */}
          <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 16, flexWrap: 'wrap' }}>
              <div style={{ fontFamily: 'var(--font-serif)', fontSize: 17, color: 'var(--text-primary)' }}>
                {activeChapter ? (activeChapter.title || t('pentimento.untitled', 'Untitled')) : ''}
              </div>
              <DeviceFilterChips summary={summary} deviceFilter={deviceFilter} onChange={handleDeviceChange} />
              <span style={{ flex: 1 }} />
              {/* continuous legend */}
              <div style={{ display: 'flex', alignItems: 'center', gap: 9, fontSize: 11, color: 'var(--text-tertiary)', fontFamily: 'var(--font-mono)' }}>
                <span>{t('pentimento.legend.clean', 'clean')}</span>
                <span style={{ width: 130, height: 8, borderRadius: 4, background: 'linear-gradient(90deg, rgb(63,160,147), rgb(217,151,63), rgb(196,84,74))' }} />
                <span>{t('pentimento.legend.fought', 'fought')}</span>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, marginLeft: 6 }}>
                  <span style={{ width: 10, height: 10, borderRadius: 2, background: 'rgb(138,111,208)' }} />
                  {t('pentimento.legend.night', 'after midnight')}
                </span>
              </div>
            </div>

            <div style={{ flex: 1, overflowY: 'auto', paddingRight: 4 }}>
              {!activeChapter && (
                <div style={{ color: 'var(--text-secondary)', fontSize: 14, marginTop: 20 }}>
                  {t('pentimento.pickChapter', 'Select a chapter from the timeline bar to see how it was written.')}
                </div>
              )}
              {activeChapter && loading && <div style={{ color: 'var(--text-secondary)', fontSize: 13 }}>{t('pentimento.loading', 'Loading writing history…')}</div>}
              {activeChapter && !loading && !hasData && (
                <div style={{ color: 'var(--text-secondary)', fontSize: 14, lineHeight: 1.6, maxWidth: 460, marginTop: 20 }}>
                  {t('pentimento.empty', 'No writing history for this chapter yet. Keep writing with process capture on, and the effort behind each paragraph will paint in here.')}
                </div>
              )}
              {activeChapter && !loading && hasData && proseParas.map((text, i) => {
                const p = byIndex.get(i)
                const { rgb, alpha } = p ? heatColor(p) : { rgb: '128,128,128', alpha: 0 }
                const active = hover === i
                return (
                  <div key={i} onMouseEnter={() => setHover(i)}
                    style={{
                      position: 'relative', background: `rgba(${rgb},${active ? Math.min(0.62, alpha + 0.12) : alpha})`,
                      padding: '8px 12px', marginBottom: 6,
                      transition: 'background .14s ease, transform .14s ease', transform: active ? 'translateX(2px)' : 'none',
                    }}>
                    <p style={{ margin: 0, fontFamily: 'var(--font-serif)', fontSize: 15, lineHeight: 1.7, color: 'var(--text-primary)' }}>
                      {text.trim() || <span style={{ opacity: 0.3 }}>·</span>}
                    </p>
                  </div>
                )
              })}
            </div>
          </div>

          {/* Right: inspector + totals */}
          <div style={{ width: 300, flexShrink: 0, display: 'flex', flexDirection: 'column', gap: 16 }}>
            <div style={{ background: 'var(--bg-surface)', border: '1px solid var(--border-subtle)', borderLeft: '2px solid var(--accent-amber)', borderRadius: 4, padding: 16, minHeight: 150 }}>
              <SectionLabel>{t('pentimento.inspector', 'Paragraph Inspector')}</SectionLabel>
              {hovered ? (
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px 12px' }}>
                  <Stat label={t('pentimento.timeHere', 'time here')} value={fmtDuration(hovered.time_ms)} />
                  <Stat label={t('pentimento.reworked', 'reworked')} value={`${Math.round(hovered.churn * 100)}%`} />
                  <Stat label={t('pentimento.revisions', 'revisions')} value={hovered.revisions} />
                  <Stat label={t('pentimento.night', 'after midnight')} value={`${Math.round(hovered.night_ratio * 100)}%`} />
                </div>
              ) : (
                <div style={{ fontSize: 13, color: 'var(--text-secondary)', fontStyle: 'italic' }}>
                  {t('pentimento.hoverHint', 'Hover a paragraph to read its biography.')}
                </div>
              )}
            </div>

            <div style={{ background: 'var(--bg-surface)', border: '1px solid var(--border-subtle)', borderRadius: 4, padding: 16 }}>
              <SectionLabel>{t('pentimento.projectTotals', 'Project Totals')}</SectionLabel>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px 12px' }}>
                <Stat label={t('pentimento.wordsKept', 'words kept')} value={(S.kept_words || 0).toLocaleString()} big />
                <Stat label={t('pentimento.wordsDeleted', 'words deleted')} value={(S.deleted_words || 0).toLocaleString()} big />
                <Stat label={t('pentimento.timeSpent', 'time writing')} value={fmtDuration(S.total_time_ms)} big />
                <Stat label={t('pentimento.sessions', 'sessions')} value={S.sessions || 0} big />
              </div>
              {(S.focus_sessions?.total || 0) > 0 && (
                <div style={{ marginTop: 12, paddingTop: 10, borderTop: '1px solid var(--border-subtle)' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', fontSize: 11, fontFamily: 'var(--font-mono)' }}>
                    <span style={{ color: 'var(--text-tertiary)', textTransform: 'uppercase', fontSize: 9, letterSpacing: '.06em' }}>
                      {t('pentimento.focusSessions', 'Focus sessions')}
                    </span>
                    <span style={{ color: 'var(--accent-amber)' }}>
                      {S.focus_sessions.completed}/{S.focus_sessions.total}
                    </span>
                  </div>
                  <div style={{ display: 'flex', gap: 10, marginTop: 5, fontSize: 10, fontFamily: 'var(--font-mono)', color: 'var(--text-secondary)' }}>
                    {S.focus_sessions.by_category?.rewarding > 0 && (
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, color: FOCUS_THEMES.rewarding.badgeText }}>
                        <FocusCategoryIcon category="rewarding" size={10} /> {S.focus_sessions.by_category.rewarding}
                      </span>
                    )}
                    {S.focus_sessions.by_category?.punishing > 0 && (
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, color: FOCUS_THEMES.punishing.badgeText }}>
                        <FocusCategoryIcon category="punishing" size={10} /> {S.focus_sessions.by_category.punishing}
                      </span>
                    )}
                    {S.focus_sessions.by_category?.neutral > 0 && (
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, color: FOCUS_THEMES.neutral.badgeText }}>
                        <FocusCategoryIcon category="neutral" size={10} /> {S.focus_sessions.by_category.neutral}
                      </span>
                    )}
                  </div>
                </div>
              )}
              {S.chain_head_hash && (
                <div style={{ marginTop: 12, fontSize: 10, fontFamily: 'var(--font-mono)', color: 'var(--text-tertiary)', wordBreak: 'break-all' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 3 }}>
                    <span>{t('pentimento.receipt', 'receipt')} (SHA-256)</span>
                    <button
                      type="button"
                      onClick={() => {
                        navigator.clipboard?.writeText(S.chain_head_hash)
                        setCopiedSeal('__head__')
                        setTimeout(() => setCopiedSeal((c) => (c === '__head__' ? '' : c)), 1600)
                      }}
                      style={{ background: 'none', border: 'none', padding: 0, cursor: 'pointer', fontFamily: 'var(--font-mono)', fontSize: 9, color: 'var(--accent-amber)' }}
                    >
                      {copiedSeal === '__head__' ? t('pentimento.copied', 'Copied') : t('pentimento.copySeal', 'Copy SHA-256')}
                    </button>
                  </div>
                  <div style={{ userSelect: 'all', color: 'var(--text-secondary)', lineHeight: 1.35 }}>
                    {S.chain_head_hash}
                  </div>
                </div>
              )}
              {receipts.length > 0 && (() => {
                const scoped = chapterId
                  ? receipts.filter((r) => String(r.chapter_id) === String(chapterId))
                  : receipts
                const list = scoped.length > 0 ? scoped : receipts
                return (
                  <div style={{ marginTop: 10, paddingTop: 10, borderTop: '1px solid var(--border-subtle)' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                      <button
                        type="button"
                        onClick={() => setShowSeals((v) => !v)}
                        style={{ background: 'none', border: 'none', padding: 0, cursor: 'pointer', fontFamily: 'var(--font-mono)', fontSize: 10, color: 'var(--accent-amber)' }}
                      >
                        {showSeals ? '▾' : '▸'} {t('pentimento.tsaSealsTitle', 'TSA Seals (SHA-256)')} ({list.length})
                      </button>
                      <a
                        href="https://fleshnote.org"
                        target="_blank"
                        rel="noopener noreferrer"
                        style={{ fontFamily: 'var(--font-mono)', fontSize: 9, color: 'var(--text-tertiary)', textDecoration: 'underline' }}
                      >
                        fleshnote.org
                      </a>
                    </div>
                    {showSeals && (
                      <div style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 200, overflowY: 'auto' }}>
                        {list.map((r) => (
                          <div key={r.id || r.anchored_hash} style={{ padding: '5px 7px', background: 'var(--bg-deep)', border: '1px solid var(--border-subtle)', borderRadius: 3 }}>
                            <div style={{ display: 'flex', justifyContent: 'space-between', fontFamily: 'var(--font-mono)', fontSize: 9, color: 'var(--text-tertiary)' }}>
                              <span>{r.status || 'pending'}</span>
                              <span>{fmtDate(r.server_time || r.client_time)}</span>
                            </div>
                            <div style={{ fontFamily: 'var(--font-mono)', fontSize: 9.5, color: 'var(--text-primary)', wordBreak: 'break-all', userSelect: 'all', marginTop: 2 }}>
                              {r.anchored_hash}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )
              })()}
              {Object.keys(S.devices || {}).length > 1 && (
                <div style={{ marginTop: 12, display: 'flex', flexDirection: 'column', gap: 5 }}>
                  <SectionLabel>{t('pentimento.byDevice', 'By device')}</SectionLabel>
                  {Object.entries(S.devices).sort((a, b) => (b[1].time_ms || 0) - (a[1].time_ms || 0)).map(([id, d]) => (
                    <div key={id} style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 11, fontFamily: 'var(--font-mono)' }}>
                      <span style={{ width: 8, height: 8, borderRadius: 2, background: deviceColor(id), flexShrink: 0 }} />
                      <span style={{ color: 'var(--text-secondary)', flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {deviceLabel(id, S.current_device, t, S.devices?.[id])}
                      </span>
                      <span style={{ color: 'var(--text-tertiary)' }}>{d.sessions} · {fmtDuration(d.time_ms)}</span>
                    </div>
                  ))}
                </div>
              )}
              <button onClick={() => setShowcase(true)} disabled={!summary || !S.sessions}
                style={{ marginTop: 14, width: '100%', padding: '9px 12px', background: 'var(--accent-amber)', color: '#1a1508', border: 'none', borderRadius: 4, fontFamily: 'var(--font-mono)', fontSize: 12, fontWeight: 600, letterSpacing: '.04em', cursor: (summary && S.sessions) ? 'pointer' : 'not-allowed', opacity: (summary && S.sessions) ? 1 : 0.5 }}>
                {t('pentimento.saveShowcase', 'Save Showcase Image')}
              </button>
            </div>

            <div style={{ background: 'var(--bg-surface)', border: '1px solid var(--border-subtle)', borderRadius: 4, padding: 16, display: 'flex', flexDirection: 'column', gap: 10 }}>
              <SectionLabel>{t('pentimento.simulation', 'Simulation')}</SectionLabel>
              <button onClick={startSimulation} disabled={!activeChapter || loading}
                style={{ width: '100%', padding: '9px 12px', background: 'transparent', border: '1px solid var(--accent-amber)', color: 'var(--accent-amber)', borderRadius: 4, fontFamily: 'var(--font-mono)', fontSize: 12, fontWeight: 600, letterSpacing: '.04em', cursor: (activeChapter && !loading) ? 'pointer' : 'not-allowed', opacity: (activeChapter && !loading) ? 1 : 0.5 }}>
                {t('pentimento.simulate', 'Replay Writing')}
              </button>
              <button onClick={() => setShowFlptmExport(true)} disabled={!activeChapter && !S.sessions}
                style={{ width: '100%', padding: '8px 12px', background: 'transparent', border: '1px solid var(--border-subtle)', color: 'var(--text-secondary)', borderRadius: 4, fontFamily: 'var(--font-mono)', fontSize: 11, fontWeight: 600, letterSpacing: '.04em', cursor: (activeChapter || S.sessions) ? 'pointer' : 'not-allowed', opacity: (activeChapter || S.sessions) ? 1 : 0.5 }}>
                {t('pentimento.exportFlptm', 'Export .flptm Replay')}
              </button>
            </div>
          </div>
        </>
      )}

      {simMode && <KamikazeParticleLayer particles={particles} />}

      {showcase && (
        <ShowcaseModal onClose={() => setShowcase(false)}
          projectName={projectConfig?.project_name || 'FleshNote'}
          chapterTitle={activeChapter?.title || ''} paras={paras} summary={S} />
      )}

      {showFlptmExport && (
        <ExportFlptmModal
          onClose={() => setShowFlptmExport(false)}
          projectPath={projectPath}
          projectName={projectConfig?.project_name || 'FleshNote'}
          activeChapter={activeChapter}
        />
      )}
    </div>
  )
}

function SectionLabel({ children }) {
  return <div style={{ fontSize: 10, fontFamily: 'var(--font-mono)', letterSpacing: '.1em', textTransform: 'uppercase', color: 'var(--text-tertiary)', marginBottom: 12 }}>{children}</div>
}

// Desktop or phone glyph for a device.
function DeviceIcon({ kind, title, size = 12 }) {
  const common = { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round', style: { flexShrink: 0 } }
  return kind === 'mobile'
    ? (
      <svg {...common} aria-label={title} role="img">
        {title && <title>{title}</title>}
        <rect x="6" y="2" width="12" height="20" rx="2" />
        <line x1="11" y1="18" x2="13" y2="18" />
      </svg>
    )
    : (
      <svg {...common} aria-label={title} role="img">
        {title && <title>{title}</title>}
        <rect x="2" y="4" width="20" height="13" rx="1" />
        <line x1="8" y1="21" x2="16" y2="21" />
        <line x1="12" y1="17" x2="12" y2="21" />
      </svg>
    )
}

function DeviceDot({ deviceId }) {
  if (!deviceId) return null
  return <span style={{ width: 8, height: 8, borderRadius: 2, background: deviceColor(deviceId), display: 'inline-block', flexShrink: 0 }} />
}

// Filter chips: All devices / This device / Device xxxx… (only when the project
// actually contains writing from more than one device).
function DeviceFilterChips({ summary, deviceFilter, onChange }) {
  const { t } = useTranslation()
  const devices = summary?.devices || {}
  const ids = Object.keys(devices).sort((a, b) => (devices[b].time_ms || 0) - (devices[a].time_ms || 0))
  if (ids.length < 2) return null
  const chips = ['all', ...ids]
  return (
    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
      {chips.map(id => {
        const active = deviceFilter === id
        const label = id === 'all'
          ? t('pentimento.allDevices', 'All devices')
          : deviceLabel(id, summary?.current_device, t, devices[id])
        return (
          <button key={id} onClick={() => onChange(id)} title={id === 'all' ? null : id}
            style={{
              display: 'inline-flex', alignItems: 'center', gap: 6, padding: '4px 10px',
              background: active ? 'var(--accent-amber)' : 'var(--bg-surface)',
              border: `1px solid ${active ? 'var(--accent-amber)' : 'var(--border-subtle)'}`,
              color: active ? '#1a1508' : 'var(--text-secondary)',
              borderRadius: 3, fontFamily: 'var(--font-mono)', fontSize: 11, cursor: 'pointer',
            }}>
            {id !== 'all' && <span style={{ width: 8, height: 8, borderRadius: 2, background: deviceColor(id) }} />}
            {label}
          </button>
        )
      })}
    </div>
  )
}
function Stat({ label, value, big }) {
  return (
    <div>
      <div style={{ fontFamily: 'var(--font-mono)', fontSize: big ? 18 : 14, color: 'var(--accent-amber)' }}>{value}</div>
      <div style={{ fontFamily: 'var(--font-mono)', fontSize: 9, letterSpacing: '.06em', textTransform: 'uppercase', color: 'var(--text-tertiary)', marginTop: 2 }}>{label}</div>
    </div>
  )
}

function fmtDate(iso) {
  if (!iso) return ''
  try { return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) } catch { return '' }
}

function ShowcaseModal({ onClose, projectName, chapterTitle, paras, summary }) {
  const { t } = useTranslation()
  const cardRef = useRef(null)
  const [saving, setSaving] = useState(false)
  const [msg, setMsg] = useState(null)

  const handleSave = useCallback(async () => {
    if (!cardRef.current) return
    setSaving(true); setMsg(null)
    const r = cardRef.current.getBoundingClientRect()
    try {
      const res = await window.api.captureShowcase({
        rect: { x: r.left, y: r.top, width: r.width, height: r.height },
        defaultName: `${(projectName || 'fleshnote').replace(/[^\w-]+/g, '_')}_process.png`,
      })
      setMsg(res?.saved ? t('pentimento.saved', 'Saved ✓') : t('pentimento.saveCancelled', 'Not saved'))
    } catch { setMsg(t('pentimento.saveFailed', 'Could not save image')) }
    finally { setSaving(false) }
  }, [projectName, t])

  const maxHeat = Math.max(...paras.map(p => p.heat || 0), 0.001)

  return (
    <div className="settings-modal-overlay" onClick={onClose}>
      <div onClick={e => e.stopPropagation()} style={{ display: 'flex', flexDirection: 'column', gap: 14, alignItems: 'center' }}>
        <div ref={cardRef} style={{ width: 900, height: 506, background: 'linear-gradient(160deg,#12151d,#0d1016)', position: 'relative', padding: 44, boxSizing: 'border-box', color: '#e7e1d4', overflow: 'hidden', fontFamily: 'var(--font-serif)', border: '1px solid #232838' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}>
            <div>
              <div style={{ fontFamily: 'var(--font-mono)', fontSize: 12, letterSpacing: '.24em', color: '#d9973f' }}>◈ FLESHNOTE · PENTIMENTO</div>
              <div style={{ fontSize: 34, fontWeight: 600, marginTop: 10, color: '#fff' }}>{projectName}</div>
              {chapterTitle && <div style={{ fontSize: 15, color: '#8b92a3', marginTop: 2 }}>{chapterTitle}</div>}
            </div>
            <div style={{ textAlign: 'right', fontFamily: 'var(--font-mono)', fontSize: 11, color: '#565e70' }}>
              {fmtDate(summary.first_session)} → {fmtDate(summary.last_session)}
            </div>
          </div>
          <div style={{ display: 'flex', alignItems: 'flex-end', gap: 2, height: 120, marginTop: 34 }}>
            {paras.map((p, i) => {
              const { rgb } = heatColor(p)
              return <div key={i} style={{ flex: 1, minWidth: 2, height: `${20 + (p.heat / maxHeat) * 100}%`, background: `rgb(${rgb})`, opacity: 0.5 + clamp01(p.heat) * 0.5 }} />
            })}
          </div>
          <div style={{ display: 'flex', gap: 40, marginTop: 40 }}>
            <CardStat n={(summary.kept_words || 0).toLocaleString()} l={t('pentimento.wordsKept', 'words kept')} />
            <CardStat n={(summary.deleted_words || 0).toLocaleString()} l={t('pentimento.wordsDeleted', 'words deleted')} />
            <CardStat n={fmtDuration(summary.total_time_ms)} l={t('pentimento.timeSpent', 'time writing')} />
            <CardStat n={summary.sessions || 0} l={t('pentimento.sessions', 'sessions')} />
            {(summary.focus_sessions?.total || 0) > 0 && (
              <CardStat
                n={`${summary.focus_sessions.completed}/${summary.focus_sessions.total}`}
                l={t('pentimento.focusSessions', 'Focus sessions')}
              />
            )}
          </div>
          {summary.chain_head_hash && (
            <div style={{ position: 'absolute', bottom: 20, right: 44, fontFamily: 'var(--font-mono)', fontSize: 9.5, color: '#3fa093' }}>
              sealed · {summary.chain_head_hash}
            </div>
          )}
        </div>
        <div style={{ display: 'flex', gap: 12, alignItems: 'center' }}>
          {msg && <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>{msg}</span>}
          <button className="import-btn secondary" onClick={onClose}>{t('pentimento.close', 'Close')}</button>
          <button className="import-btn" onClick={handleSave} disabled={saving}>
            {saving ? t('pentimento.saving', 'Saving…') : t('pentimento.savePng', 'Save PNG')}
          </button>
        </div>
      </div>
    </div>
  )
}

function CardStat({ n, l }) {
  return (
    <div>
      <div style={{ fontFamily: 'var(--font-mono)', fontSize: 30, color: '#d9973f' }}>{n}</div>
      <div style={{ fontFamily: 'var(--font-mono)', fontSize: 11, letterSpacing: '.08em', textTransform: 'uppercase', color: '#8b92a3', marginTop: 4 }}>{l}</div>
    </div>
  )
}

function fmtBytes(bytes) {
  if (!bytes || bytes < 1024) return `${bytes || 0} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

function ExportFlptmModal({ onClose, projectPath, projectName, activeChapter }) {
  const { t } = useTranslation()
  const [scope, setScope] = useState(activeChapter ? 'chapter' : 'book')
  const [format, setFormat] = useState('flptm')
  const [mode, setMode] = useState('replay')
  const [exporting, setExporting] = useState(false)
  const [statusMsg, setStatusMsg] = useState(null)

  const modes = [
    {
      id: 'replay',
      title: t('pentimento.flptmModeReplay', 'Compact Replay'),
      desc: t('pentimento.flptmModeReplayDesc', 'Full writing history with WPM pacing, focus flags, and Kamikaze bursts in the smallest shareable file.'),
    },
    {
      id: 'censored',
      title: t('pentimento.flptmModeCensored', 'Censored Runes'),
      desc: t('pentimento.flptmModeCensoredDesc', 'Replaces non-final drafts, cut scenes, and pin notes with Old Hungarian runes before export. Safe for public sharing.'),
    },
    {
      id: 'verifiable',
      title: t('pentimento.flptmModeVerifiable', 'Verifiable Full'),
      desc: t('pentimento.flptmModeVerifiableDesc', 'Includes packed ops and TSA receipts so SHA-256 chains verify without your project database.'),
    },
    {
      id: 'censored_verifiable',
      title: t('pentimento.flptmModeCensoredVerifiable', 'Censored + Receipts'),
      desc: t('pentimento.flptmModeCensoredVerifiableDesc', 'Redacts scrapped drafts with Old Hungarian runes while keeping sealed session hashes and TSA timestamp receipts (no raw ops exported).'),
    },
  ]

  const handleExport = useCallback(async () => {
    if (!projectPath || exporting) return
    setExporting(true)
    setStatusMsg(null)
    const slug = (s) => (s || 'fleshnote').replace(/[^\w-]+/g, '_').replace(/^_+|_+$/g, '') || 'fleshnote'
    const baseName = scope === 'chapter' && activeChapter
      ? `${slug(projectName)}_${slug(activeChapter.title)}_${mode}`
      : `${slug(projectName)}_book_${mode}`
    try {
      const res = await window.api.pentimentoExportFlptm({
        project_path: projectPath,
        chapter_id: scope === 'chapter' && activeChapter ? activeChapter.id : null,
        mode,
        format,
        defaultName: baseName,
      })
      if (res?.status === 'ok') {
        setStatusMsg({
          ok: true,
          text: t('pentimento.flptmExported', 'Saved · {{size}} ({{sessions}} sessions)', {
            size: fmtBytes(res.byte_size),
            sessions: res.sessions ?? 0,
          }),
        })
      } else if (res?.status === 'cancelled') {
        setStatusMsg({ ok: false, text: t('pentimento.saveCancelled', 'Not saved') })
      } else {
        setStatusMsg({ ok: false, text: res?.message || res?.detail || t('pentimento.exportFailed', 'Export failed') })
      }
    } catch (err) {
      setStatusMsg({ ok: false, text: err?.message || t('pentimento.exportFailed', 'Export failed') })
    } finally {
      setExporting(false)
    }
  }, [projectPath, projectName, activeChapter, scope, format, mode, exporting, t])

  return (
    <div className="settings-modal-overlay" onClick={onClose}>
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          width: 480,
          maxWidth: '92vw',
          background: 'var(--bg-surface)',
          border: '1px solid var(--border-subtle)',
          borderRadius: 6,
          padding: 24,
          display: 'flex',
          flexDirection: 'column',
          gap: 18,
          color: 'var(--text-primary)',
        }}
      >
        <div>
          <div style={{ fontFamily: 'var(--font-mono)', fontSize: 10, letterSpacing: '.14em', textTransform: 'uppercase', color: 'var(--accent-amber)' }}>
            FLESHNOTE · .FLPTM
          </div>
          <div style={{ fontFamily: 'var(--font-serif)', fontSize: 20, marginTop: 4 }}>
            {t('pentimento.exportFlptmTitle', 'Export Portable Replay')}
          </div>
        </div>

        {/* Scope */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div style={{ fontFamily: 'var(--font-mono)', fontSize: 10, letterSpacing: '.08em', textTransform: 'uppercase', color: 'var(--text-tertiary)' }}>
            {t('pentimento.exportScope', 'Scope')}
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
            <button
              type="button"
              disabled={!activeChapter}
              onClick={() => setScope('chapter')}
              style={{
                padding: '9px 10px',
                borderRadius: 4,
                fontFamily: 'var(--font-mono)',
                fontSize: 11,
                cursor: activeChapter ? 'pointer' : 'not-allowed',
                opacity: activeChapter ? 1 : 0.45,
                background: scope === 'chapter' ? 'rgba(217, 151, 63, 0.14)' : 'transparent',
                border: `1px solid ${scope === 'chapter' ? 'var(--accent-amber)' : 'var(--border-subtle)'}`,
                color: scope === 'chapter' ? 'var(--accent-amber)' : 'var(--text-secondary)',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
              title={activeChapter?.title || ''}
            >
              {activeChapter ? activeChapter.title : t('pentimento.noChapter', 'No chapter')}
            </button>
            <button
              type="button"
              onClick={() => setScope('book')}
              style={{
                padding: '9px 10px',
                borderRadius: 4,
                fontFamily: 'var(--font-mono)',
                fontSize: 11,
                cursor: 'pointer',
                background: scope === 'book' ? 'rgba(217, 151, 63, 0.14)' : 'transparent',
                border: `1px solid ${scope === 'book' ? 'var(--accent-amber)' : 'var(--border-subtle)'}`,
                color: scope === 'book' ? 'var(--accent-amber)' : 'var(--text-secondary)',
              }}
            >
              {t('pentimento.wholeBook', 'Whole book')}
            </button>
          </div>
        </div>

        {/* Output File Format */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div style={{ fontFamily: 'var(--font-mono)', fontSize: 10, letterSpacing: '.08em', textTransform: 'uppercase', color: 'var(--text-tertiary)' }}>
            {t('pentimento.exportFormat', 'Output File')}
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
            {[
              {
                id: 'flptm',
                title: t('pentimento.exportFmtFlptm', '.flptm Package'),
                desc: t('pentimento.exportFmtFlptmDesc', 'Compact replay file for FleshNote'),
              },
              {
                id: 'html',
                title: t('pentimento.exportFmtHtml', 'Standalone .html'),
                desc: t('pentimento.exportFmtHtmlDesc', 'Offline web page — plays in any browser'),
              },
            ].map((fmt) => {
              const active = format === fmt.id
              return (
                <button
                  key={fmt.id}
                  type="button"
                  onClick={() => setFormat(fmt.id)}
                  style={{
                    textAlign: 'left',
                    padding: '9px 10px',
                    borderRadius: 4,
                    cursor: 'pointer',
                    background: active ? 'rgba(217, 151, 63, 0.14)' : 'transparent',
                    border: `1px solid ${active ? 'var(--accent-amber)' : 'var(--border-subtle)'}`,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 2,
                  }}
                >
                  <div style={{ fontFamily: 'var(--font-mono)', fontSize: 11, fontWeight: 600, color: active ? 'var(--accent-amber)' : 'var(--text-primary)' }}>
                    {fmt.title}
                  </div>
                  <div style={{ fontSize: 11, lineHeight: 1.35, color: 'var(--text-secondary)' }}>
                    {fmt.desc}
                  </div>
                </button>
              )
            })}
          </div>
        </div>

        {/* Mode */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div style={{ fontFamily: 'var(--font-mono)', fontSize: 10, letterSpacing: '.08em', textTransform: 'uppercase', color: 'var(--text-tertiary)' }}>
            {t('pentimento.exportMode', 'Format Mode')}
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {modes.map((m) => {
              const active = mode === m.id
              return (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => setMode(m.id)}
                  style={{
                    textAlign: 'left',
                    padding: '10px 12px',
                    borderRadius: 4,
                    cursor: 'pointer',
                    background: active ? 'rgba(217, 151, 63, 0.12)' : 'rgba(255,255,255,0.015)',
                    border: `1px solid ${active ? 'var(--accent-amber)' : 'var(--border-subtle)'}`,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 3,
                  }}
                >
                  <div style={{ fontFamily: 'var(--font-mono)', fontSize: 12, fontWeight: 600, color: active ? 'var(--accent-amber)' : 'var(--text-primary)' }}>
                    {m.title}
                  </div>
                  <div style={{ fontSize: 12, lineHeight: 1.4, color: 'var(--text-secondary)' }}>
                    {m.desc}
                  </div>
                </button>
              )
            })}
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 10, justifyContent: 'flex-end', marginTop: 4 }}>
          {statusMsg && (
            <span style={{
              marginRight: 'auto',
              fontSize: 11,
              fontFamily: 'var(--font-mono)',
              color: statusMsg.ok ? '#6ec492' : 'var(--text-secondary)',
            }}>
              {statusMsg.text}
            </span>
          )}
          <button className="import-btn secondary" onClick={onClose} disabled={exporting}>
            {t('pentimento.close', 'Close')}
          </button>
          <button className="import-btn" onClick={handleExport} disabled={exporting}>
            {exporting
              ? t('pentimento.exporting', 'Exporting…')
              : format === 'html'
                ? t('pentimento.exportBtnHtml', 'Export .html')
                : t('pentimento.exportBtn', 'Export .flptm')}
          </button>
        </div>
      </div>
    </div>
  )
}
