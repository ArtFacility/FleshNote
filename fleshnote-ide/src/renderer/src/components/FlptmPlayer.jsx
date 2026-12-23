import { useState, useEffect, useMemo, useRef, useCallback } from 'react'
import { useTranslation } from 'react-i18next'
import { FOCUS_THEMES } from '../utils/focusModeMeta'
import FocusFlagBadge, { FocusCategoryIcon } from './FocusBadge'
import { useKamikazeExplosion, KamikazeParticleLayer } from './focus-modes/KamikazeExplosion'
import {
  applyEdits,
  deriveSrcTallies,
  collectInstantPasteBatch,
  applyPasteBatchToParas,
} from '../utils/pentimentoReplay'
import { buildFlptmReplaySteps } from '../utils/flptmFormat'

function deviceColor(id) {
  let h = 0
  for (let i = 0; i < (id || '').length; i++) h = (h * 31 + id.charCodeAt(i)) % 360
  return `hsl(${h}, 55%, 62%)`
}

function fmtDuration(ms) {
  const s = Math.round((ms || 0) / 1000)
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60)
  if (h > 0) return `${h}h ${m}m`
  if (m > 0) return `${m}m ${s % 60}s`
  return `${s}s`
}

function fmtDate(iso) {
  if (!iso) return ''
  try {
    return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
  } catch { return '' }
}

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

function DeviceIcon({ kind, title, size = 12 }) {
  const common = {
    width: size, height: size, viewBox: '0 0 24 24', fill: 'none',
    stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round',
    style: { flexShrink: 0 },
  }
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

function SectionLabel({ children }) {
  return (
    <div style={{
      fontSize: 10, fontFamily: 'var(--font-mono)', letterSpacing: '.1em',
      textTransform: 'uppercase', color: 'var(--text-tertiary)', marginBottom: 12,
    }}>
      {children}
    </div>
  )
}

function Stat({ label, value }) {
  return (
    <div>
      <div style={{ fontFamily: 'var(--font-mono)', fontSize: 14, color: 'var(--accent-amber)' }}>{value}</div>
      <div style={{
        fontFamily: 'var(--font-mono)', fontSize: 9, letterSpacing: '.06em',
        textTransform: 'uppercase', color: 'var(--text-tertiary)', marginTop: 2,
      }}>
        {label}
      </div>
    </div>
  )
}

export default function FlptmPlayer({ payload, fileName, verification, onClose }) {
  const { t } = useTranslation()
  const chapters = payload?.chapters || []
  const [chapterIdx, setChapterIdx] = useState(0)

  const [simSteps, setSimSteps] = useState([])
  const [isPlaying, setIsPlaying] = useState(false)
  const [speedMultiplier, setSpeedMultiplier] = useState(3)
  const [simParas, setSimParas] = useState([])
  const [currentStepIndex, setCurrentStepIndex] = useState(0)
  const [currentOpCharIndex, setCurrentOpCharIndex] = useState(0)
  const [simWords, setSimWords] = useState(0)
  const [simDeleted, setSimDeleted] = useState(0)
  const [hudSess, setHudSess] = useState('1')
  const [hudDevice, setHudDevice] = useState(null)
  const [hudDeviceInfo, setHudDeviceInfo] = useState(null)
  const [hudFocus, setHudFocus] = useState(null)
  const [eventText, setEventText] = useState('')
  const [eventStep, setEventStep] = useState(null)
  const [caretPara, setCaretPara] = useState(null)
  const [caretOffset, setCaretOffset] = useState(0)
  const [glowState, setGlowState] = useState(null)
  const [kamikazeFlash, setKamikazeFlash] = useState(false)
  const [pasteFlash, setPasteFlash] = useState(false)
  const [showSeals, setShowSeals] = useState(false)
  const [copiedHash, setCopiedHash] = useState('')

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

  useEffect(() => {
    if (!payload) return
    if (simTimerRef.current) clearTimeout(simTimerRef.current)
    setIsPlaying(false)
    clearParticles()
    setKamikazeFlash(false)
    setPasteFlash(false)
    const { steps } = buildFlptmReplaySteps(payload, chapterIdx, t)
    setSimSteps(steps)
    setSimParas([])
    setCurrentStepIndex(0)
    setCurrentOpCharIndex(0)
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

    const startTimer = setTimeout(() => setIsPlaying(true), 180)
    return () => clearTimeout(startTimer)
  }, [payload, chapterIdx, t, clearParticles])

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

    setTimeout(() => setIsPlaying(true), 100)
  }, [clearParticles])

  const togglePlay = useCallback(() => {
    setIsPlaying(prev => !prev)
  }, [])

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
    setSimWords(text ? text.split(/\s+/).filter(Boolean).length : 0)
  }, [simParas])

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
  const progressPercent = simSteps.length ? (currentStepIndex / simSteps.length) * 100 : 0
  const srcTallies = useMemo(() => deriveSrcTallies(simSteps, currentStepIndex), [simSteps, currentStepIndex])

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
      <span style={{
        position: 'absolute', insetInlineEnd: -8, top: '50%',
        transform: 'translateY(-50%)', display: 'inline-flex', gap: 4,
      }}>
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

  const activeFocusTheme = hudFocus ? hudFocus.theme : null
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

  const trustPill = useMemo(() => {
    if (payload?.mode === 'censored_verifiable') {
      if (verification?.ok) {
        const recText = verification.anchoredReceipts > 0 ? ` · ${verification.anchoredReceipts} TSA` : ''
        return {
          text: t('pentimento.flptmCensoredVerifiedPill', '◈ Censored · ✓ {{n}} sealed{{tsa}}', {
            n: verification.verifiedSessions,
            tsa: recText,
          }),
          style: { background: 'rgba(63, 160, 147, 0.14)', border: '1px solid rgba(217, 151, 63, 0.48)', color: '#78d4c6' },
        }
      }
      return {
        text: t('pentimento.flptmTamperedPill', '✗ Chain Verification Failed'),
        style: { background: 'rgba(196, 84, 74, 0.16)', border: '1px solid rgba(196, 84, 74, 0.48)', color: '#f08a80' },
      }
    }
    if (payload?.redacted) {
      return {
        text: t('pentimento.flptmCensoredPill', '◈ Censored Runes'),
        style: { background: 'rgba(217, 151, 63, 0.14)', border: '1px solid rgba(217, 151, 63, 0.4)', color: '#ebc078' },
      }
    }
    if (payload?.mode === 'verifiable') {
      if (verification?.ok) {
        const recText = verification.anchoredReceipts > 0 ? ` · ${verification.anchoredReceipts} TSA` : ''
        return {
          text: t('pentimento.flptmVerifiedPill', '✓ Verified · {{n}} sessions{{tsa}}', {
            n: verification.verifiedSessions,
            tsa: recText,
          }),
          style: { background: 'rgba(63, 160, 147, 0.15)', border: '1px solid rgba(63, 160, 147, 0.45)', color: '#78d4c6' },
        }
      }
      return {
        text: t('pentimento.flptmTamperedPill', '✗ Chain Verification Failed'),
        style: { background: 'rgba(196, 84, 74, 0.16)', border: '1px solid rgba(196, 84, 74, 0.48)', color: '#f08a80' },
      }
    }
    return {
      text: t('pentimento.flptmReplayPill', 'FLPTM v1 · Replay'),
      style: { background: 'var(--bg-surface)', border: '1px solid var(--border-subtle)', color: 'var(--text-tertiary)' },
    }
  }, [payload, verification, t])

  const book = payload?.book || {}
  const totals = book.totals || {}
  const activeChapter = chapters[chapterIdx] || null

  const chapterSeals = useMemo(() => {
    if (!activeChapter) return []
    const sessIdx = new Map()
    ;(activeChapter.sessions || []).forEach((s, idx) => {
      if (s?.id) sessIdx.set(s.id, idx + 1)
    })
    const receipts = Array.isArray(activeChapter?.proof?.receipts) ? activeChapter.proof.receipts : []
    if (receipts.length > 0) {
      return receipts
        .filter((r) => r && r.hash)
        .map((r, i) => ({
          id: `${r.s || i}-${r.hash}`,
          label: sessIdx.has(r.s) ? `#${sessIdx.get(r.s)}` : (r.s || `#${i + 1}`),
          hash: String(r.hash),
          status: r.status || 'pending',
          time: r.server_time || r.client_time || '',
        }))
    }
    return (activeChapter.sessions || [])
      .map((s, idx) => ({ s, idx }))
      .filter(({ s }) => Boolean(s?.h))
      .map(({ s, idx }) => ({
        id: `${s.id || idx}-${s.h}`,
        label: `#${idx + 1}`,
        hash: String(s.h),
        status: 'local',
        time: s.t1 || s.t0 || '',
      }))
  }, [activeChapter])

  const copySealText = async (key, text) => {
    try {
      await navigator.clipboard?.writeText(text)
      setCopiedHash(key)
      setTimeout(() => setCopiedHash((cur) => (cur === key ? '' : cur)), 1800)
    } catch { /* ignore */ }
  }

  return (
    <div style={{
      flex: 1,
      minHeight: 0,
      overflow: 'hidden',
      display: 'flex',
      gap: 20,
      padding: 24,
      boxSizing: 'border-box',
      background: activeFocusTheme ? activeFocusTheme.stageBg : 'var(--bg-deep)',
      transition: 'background 0.55s ease',
    }}>
      <style>{`
        @keyframes blink { 50% { opacity: 0; } }
        @keyframes fadeIn { from { opacity: 0; transform: translateY(-4px); } to { opacity: 1; transform: translateY(0); } }
        @keyframes pentiGlowOld {
          0%, 100% { box-shadow: 0 0 0 1px rgba(217, 151, 63, 0.45), 0 0 12px rgba(217, 151, 63, 0.3); }
          50% { box-shadow: 0 0 0 1px rgba(217, 151, 63, 0.85), 0 0 18px rgba(217, 151, 63, 0.55); }
        }
        @keyframes pentiGlowNew {
          0% { box-shadow: 0 0 0 2px rgba(78, 161, 211, 0.9), 0 0 22px rgba(78, 161, 211, 0.65); background: rgba(78, 161, 211, 0.35); }
          100% { box-shadow: 0 0 0 1px rgba(78, 161, 211, 0.45), 0 0 10px rgba(78, 161, 211, 0.25); background: rgba(78, 161, 211, 0.2); }
        }
        .penti-fr-glow-old { background: rgba(217, 151, 63, 0.25); color: #f6d58f; border-radius: 2px; padding: 0 2px; animation: pentiGlowOld 0.8s ease-in-out infinite; }
        .penti-fr-glow-new { background: rgba(78, 161, 211, 0.22); color: #b7e4ff; border-radius: 2px; padding: 0 2px; animation: pentiGlowNew 0.9s ease-out forwards; }
      `}</style>

      {/* Left: Paper stage */}
      <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 14 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          <button
            type="button"
            onClick={onClose}
            style={{
              padding: '6px 12px',
              background: 'var(--bg-surface)',
              border: '1px solid var(--border-subtle)',
              color: 'var(--text-secondary)',
              borderRadius: 4,
              fontFamily: 'var(--font-mono)',
              fontSize: 11,
              cursor: 'pointer',
            }}
          >
            ← {t('ide.back', 'Back')}
          </button>

          <div style={{ fontFamily: 'var(--font-serif)', fontSize: 18, color: 'var(--text-primary)' }}>
            {book.title || fileName || t('pentimento.replay', 'Replay')}
            {chapters.length === 1 && activeChapter?.title ? ` — ${activeChapter.title}` : ''}
          </div>

          {chapters.length > 1 && (
            <select
              value={chapterIdx}
              onChange={(e) => setChapterIdx(parseInt(e.target.value, 10) || 0)}
              style={{
                background: 'var(--bg-surface)',
                border: '1px solid var(--border-subtle)',
                color: 'var(--text-primary)',
                borderRadius: 4,
                padding: '5px 10px',
                fontFamily: 'var(--font-mono)',
                fontSize: 11,
                cursor: 'pointer',
              }}
            >
              {chapters.map((ch, idx) => (
                <option key={ch.id || idx} value={idx}>
                  {ch.title || `Chapter ${idx + 1}`} ({ch.sessions?.length || 0})
                </option>
              ))}
            </select>
          )}

          <button
            type="button"
            onClick={() => chapterSeals.length > 0 && setShowSeals((v) => !v)}
            title={chapterSeals.length > 0 ? t('pentimento.viewSealsHint', 'Toggle SHA-256 TSA seals') : undefined}
            style={{
              fontSize: 11,
              fontFamily: 'var(--font-mono)',
              padding: '4px 8px',
              borderRadius: 4,
              cursor: chapterSeals.length > 0 ? 'pointer' : 'default',
              ...trustPill.style,
            }}
          >
            {trustPill.text}
          </button>

          <span style={{ flex: 1 }} />
          {hudFocus && <FocusFlagBadge focus={hudFocus} />}
          <span style={{
            fontSize: 11, fontFamily: 'var(--font-mono)', color: 'var(--text-secondary)',
            background: 'var(--bg-surface)', padding: '4px 8px', borderRadius: 4,
            display: 'inline-flex', alignItems: 'center', gap: 6,
          }}>
            {hudDevice && (
              <span style={{ width: 8, height: 8, borderRadius: 2, background: deviceColor(hudDevice), display: 'inline-block', flexShrink: 0 }} />
            )}
            {hudDeviceInfo && <DeviceIcon kind={hudDeviceInfo.kind} title={hudDeviceInfo.name} />}
            {hudDeviceInfo && <span>{hudDeviceInfo.name}</span>}
            {hudSess}
          </span>
        </div>

        <div
          ref={paperRef}
          style={{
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
          }}
        >
          {activeFocusTheme && (
            <div style={{
              position: 'sticky', top: -24, margin: '-24px -24px 20px -24px',
              height: 2, background: activeFocusTheme.accent, opacity: 0.7, pointerEvents: 'none',
            }} />
          )}
          {eventText && (
            <div style={{
              position: 'absolute', top: 16, right: 16,
              background: bannerStyle.background, border: bannerStyle.border, color: bannerStyle.color,
              fontFamily: 'var(--font-mono)', fontSize: 11, padding: '6px 12px', borderRadius: 4,
              zIndex: 5, display: 'inline-flex', alignItems: 'center', gap: 6, animation: 'fadeIn 0.2s ease',
            }}>
              {eventStep?.focus && <FocusCategoryIcon category={eventStep.focus.category} size={12} />}
              {eventText}
            </div>
          )}

          {simParas.map((paraText, idx) => {
            const caret = (
              <span ref={caretRef} style={{
                display: 'inline-block', width: 2, height: '1.15em',
                background: 'var(--accent-amber)', verticalAlign: '-2px', margin: '0 1px',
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
                {caretPara === null && idx === simParas.length - 1 ? caret : null}
                {runes}
              </p>
            )
          })}
        </div>
      </div>

      {/* Right: Controls + File metadata */}
      <div style={{ width: 300, flexShrink: 0, display: 'flex', flexDirection: 'column', gap: 16, overflowY: 'auto' }}>
        <div style={{ background: 'var(--bg-surface)', border: '1px solid var(--border-subtle)', borderRadius: 4, padding: 16 }}>
          <SectionLabel>{t('pentimento.simStats', 'Live Stats')}</SectionLabel>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px 12px' }}>
            <Stat label={t('pentimento.wordsWritten', 'words written')} value={simWords} />
            <Stat label={t('pentimento.wordsDeleted', 'words deleted')} value={simDeleted} />
          </div>
          {hudFocus && (
            <div style={{
              marginTop: 12, padding: '8px 10px', borderRadius: 4,
              background: hudFocus.theme.badgeBg, border: `1px solid ${hudFocus.theme.badgeBorder}`,
              color: hudFocus.theme.badgeText, fontFamily: 'var(--font-mono)', fontSize: 11,
              display: 'flex', alignItems: 'center', gap: 8,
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

          <button
            onClick={togglePlay}
            style={{
              width: '100%', padding: '9px 12px', background: 'var(--accent-amber)', color: '#1a1508',
              border: 'none', borderRadius: 4, fontFamily: 'var(--font-mono)', fontSize: 12,
              fontWeight: 600, letterSpacing: '.04em', cursor: 'pointer',
            }}
          >
            {isPlaying ? '⏸ ' + t('pentimento.pause', 'Pause') : '▶ ' + t('pentimento.play', 'Play')}
          </button>

          <button
            onClick={restartSimulation}
            style={{
              width: '100%', padding: '9px 12px', background: 'transparent',
              border: '1px solid var(--border-subtle)', color: 'var(--text-secondary)',
              borderRadius: 4, fontFamily: 'var(--font-mono)', fontSize: 12,
              fontWeight: 600, letterSpacing: '.04em', cursor: 'pointer',
            }}
          >
            {t('pentimento.restart', 'Restart')}
          </button>

          <div>
            <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 6 }}>
              <span style={{ fontFamily: 'var(--font-mono)', fontSize: 10, color: 'var(--text-secondary)' }}>{t('pentimento.speed', 'Speed')}</span>
              <span style={{ fontFamily: 'var(--font-mono)', fontSize: 10, color: 'var(--accent-amber)' }}>{speedMultiplier}x</span>
            </div>
            <input
              type="range" min="1" max="100" value={speedMultiplier}
              onChange={(e) => setSpeedMultiplier(parseInt(e.target.value, 10))}
              style={{ width: '100%', cursor: 'pointer', accentColor: 'var(--accent-amber)' }}
            />
          </div>

          <div>
            <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 6 }}>
              <span style={{ fontFamily: 'var(--font-mono)', fontSize: 10, color: 'var(--text-secondary)' }}>{t('pentimento.timeline', 'Timeline')}</span>
              <span style={{ fontFamily: 'var(--font-mono)', fontSize: 10, color: 'var(--text-secondary)' }}>{Math.round(progressPercent)}%</span>
            </div>
            <div
              style={{ height: 6, background: 'var(--line-soft, #1b2030)', borderRadius: 3, position: 'relative', overflow: 'hidden', cursor: 'pointer' }}
              onClick={handleTimelineScrub}
            >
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
        </div>

        <div style={{ background: 'var(--bg-surface)', border: '1px solid var(--border-subtle)', borderRadius: 4, padding: 16 }}>
          <SectionLabel>{t('pentimento.flptmInfo', 'Replay Summary')}</SectionLabel>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px 12px' }}>
            <Stat label={t('pentimento.sessions', 'sessions')} value={totals.sessions ?? 0} />
            <Stat label={t('pentimento.timeSpent', 'time writing')} value={fmtDuration(totals.time_ms)} />
            <Stat label={t('pentimento.wordsKept', 'words kept')} value={(totals.words_final || 0).toLocaleString()} />
            <Stat label={t('pentimento.wordsDeleted', 'words deleted')} value={(totals.deleted_words || 0).toLocaleString()} />
          </div>
          {payload?.created_at && (
            <div style={{ marginTop: 10, fontSize: 10, fontFamily: 'var(--font-mono)', color: 'var(--text-tertiary)' }}>
              {t('pentimento.exportedAt', 'exported')}: {fmtDate(payload.created_at)}
            </div>
          )}
          {verification?.issues?.length > 0 && (
            <div style={{ marginTop: 8, fontSize: 10, fontFamily: 'var(--font-mono)', color: '#f08a80', lineHeight: 1.4 }}>
              {verification.issues[0]}
            </div>
          )}
          {chapterSeals.length > 0 && (
            <div style={{ marginTop: 12, paddingTop: 10, borderTop: '1px solid var(--border-subtle)' }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                <button
                  type="button"
                  onClick={() => setShowSeals((v) => !v)}
                  style={{
                    background: 'none', border: 'none', padding: 0, cursor: 'pointer',
                    fontFamily: 'var(--font-mono)', fontSize: 10, color: 'var(--accent-amber)',
                    letterSpacing: '.04em', textAlign: 'start',
                  }}
                >
                  {showSeals ? '▾' : '▸'} {t('pentimento.tsaSealsTitle', 'TSA Seals (SHA-256)')} ({chapterSeals.length})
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
                <div style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 8, maxHeight: 240, overflowY: 'auto' }}>
                  <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                    <button
                      type="button"
                      onClick={() => copySealText('__all__', chapterSeals.map((s) => `${s.label} ${s.hash}`).join('\n'))}
                      style={{
                        background: 'transparent', border: '1px solid var(--border-subtle)', borderRadius: 3,
                        padding: '2px 7px', fontFamily: 'var(--font-mono)', fontSize: 9,
                        color: 'var(--text-secondary)', cursor: 'pointer',
                      }}
                    >
                      {copiedHash === '__all__' ? t('pentimento.copied', 'Copied') : t('pentimento.copyAllSeals', 'Copy all')}
                    </button>
                  </div>
                  {chapterSeals.map((seal) => (
                    <div
                      key={seal.id}
                      style={{
                        padding: '6px 8px',
                        background: 'var(--bg-deep)',
                        border: '1px solid var(--border-subtle)',
                        borderRadius: 3,
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 3,
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontFamily: 'var(--font-mono)', fontSize: 9, color: 'var(--text-tertiary)' }}>
                        <span>{seal.label} · {seal.status}</span>
                        <span>{seal.time ? fmtDate(seal.time) : ''}</span>
                      </div>
                      <div style={{ fontFamily: 'var(--font-mono)', fontSize: 9.5, lineHeight: 1.35, color: 'var(--text-primary)', wordBreak: 'break-all', userSelect: 'all' }}>
                        {seal.hash}
                      </div>
                      <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                        <button
                          type="button"
                          onClick={() => copySealText(seal.id, seal.hash)}
                          style={{
                            background: 'none', border: 'none', padding: 0, cursor: 'pointer',
                            fontFamily: 'var(--font-mono)', fontSize: 9,
                            color: copiedHash === seal.id ? 'var(--accent-green)' : 'var(--accent-amber)',
                          }}
                        >
                          {copiedHash === seal.id ? t('pentimento.copied', 'Copied') : t('pentimento.copySeal', 'Copy SHA-256')}
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      <KamikazeParticleLayer particles={particles} />
    </div>
  )
}
