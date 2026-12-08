import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { decodeFlptm, verifyFlptmPayload } from '../../utils/flptmFormat'

const MAX_RECENT_REPLAYS = 12

function fmtDate(iso) {
  if (!iso) return ''
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString()
}

function modeBadge(mode, t) {
  if (mode === 'censored_verifiable') {
    return {
      label: t('pentimento.flptmModeCensoredVerifiable', 'Censored + Receipts'),
      style: {
        background: 'rgba(63, 160, 147, 0.14)',
        border: '1px solid rgba(217, 151, 63, 0.45)',
        color: '#78d4c6',
      },
    }
  }
  if (mode === 'censored') {
    return {
      label: t('pentimento.flptmModeCensored', 'Censored Runes'),
      style: {
        background: 'rgba(217, 151, 63, 0.14)',
        border: '1px solid rgba(217, 151, 63, 0.38)',
        color: '#ebc078',
      },
    }
  }
  if (mode === 'verifiable') {
    return {
      label: t('pentimento.flptmModeVerifiable', 'Verifiable Full'),
      style: {
        background: 'rgba(63, 160, 147, 0.14)',
        border: '1px solid rgba(63, 160, 147, 0.42)',
        color: '#78d4c6',
      },
    }
  }
  return {
    label: t('pentimento.flptmModeReplay', 'Compact Replay'),
    style: {
      background: 'var(--bg-surface)',
      border: '1px solid var(--border-subtle)',
      color: 'var(--text-tertiary)',
    },
  }
}

export default function ReplayHome({ onOpenFlptm }) {
  const { t } = useTranslation()
  const fileInputRef = useRef(null)
  const [dropActive, setDropActive] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const [recents, setRecents] = useState([])

  useEffect(() => {
    let active = true
    window.api?.getGlobalConfig?.().then((config) => {
      if (!active) return
      if (Array.isArray(config?.recent_replays)) {
        setRecents(config.recent_replays.filter((r) => r && typeof r.path === 'string'))
      }
    }).catch(() => {})
    return () => { active = false }
  }, [])

  const persistRecents = (next) => {
    setRecents(next)
    window.api?.updateGlobalConfig?.({ recent_replays: next })?.catch?.(() => {})
  }

  const recordRecent = (filePath, fileName, payload) => {
    if (!filePath || typeof filePath !== 'string' || filePath.startsWith('webfile:')) return
    const entry = {
      path: filePath,
      fileName,
      title: payload?.book?.title || fileName,
      chapterTitle: payload?.chapters?.length === 1 ? (payload.chapters[0]?.title || null) : null,
      chapterCount: payload?.chapters?.length || 0,
      sessions: payload?.book?.totals?.sessions || 0,
      wordsFinal: payload?.book?.totals?.words_final || 0,
      mode: payload?.mode || (payload?.redacted ? 'censored' : 'replay'),
      lastOpened: new Date().toISOString(),
    }
    const next = [entry, ...recents.filter((r) => r.path !== filePath)].slice(0, MAX_RECENT_REPLAYS)
    persistRecents(next)
  }

  const openBytes = async (bytes, fileName, diskPath = null) => {
    const payload = await decodeFlptm(bytes)
    const verification = (payload.mode === 'verifiable' || payload.mode === 'censored_verifiable')
      ? await verifyFlptmPayload(payload)
      : null
    if (diskPath) recordRecent(diskPath, fileName, payload)
    onOpenFlptm?.({ payload, fileName, verification })
  }

  const handleBrowse = async () => {
    if (busy) return
    setError(null)
    if (window.api?.pentimentoOpenFlptm) {
      setBusy(true)
      try {
        const res = await window.api.pentimentoOpenFlptm()
        if (res?.status === 'ok' && res.bytes) {
          await openBytes(res.bytes, res.fileName || 'replay.flptm', res.path || null)
        } else if (res?.status === 'error') {
          setError(res.message || t('picker.flptmOpenError', 'Could not read .flptm replay file.'))
        }
      } catch (err) {
        setError(err?.message || t('picker.flptmOpenError', 'Could not read .flptm replay file.'))
      } finally {
        setBusy(false)
      }
      return
    }
    fileInputRef.current?.click()
  }

  const openFromFileInput = async (file) => {
    if (!file || busy) return
    setError(null)
    setBusy(true)
    try {
      const buf = await file.arrayBuffer()
      await openBytes(buf, file.name, null)
    } catch (err) {
      setError(err?.message || t('picker.flptmOpenError', 'Could not read .flptm replay file.'))
    } finally {
      setBusy(false)
    }
  }

  const handleDropFile = async (file) => {
    if (!file || busy) return
    setError(null)
    setBusy(true)
    try {
      const buf = await file.arrayBuffer()
      // Only resolve real disk paths in Electron; in Web mode getPathForFile triggers a server upload.
      const isElectron = typeof navigator !== 'undefined' && /Electron/i.test(navigator.userAgent || '')
      const diskPath = isElectron && window.api?.getPathForFile ? window.api.getPathForFile(file) : ''
      await openBytes(buf, file.name, diskPath || null)
    } catch (err) {
      setError(err?.message || t('picker.flptmOpenError', 'Could not read .flptm replay file.'))
    } finally {
      setBusy(false)
    }
  }

  const openRecent = async (item) => {
    if (!item?.path || busy) return
    setError(null)
    setBusy(true)
    try {
      const res = await window.api?.pentimentoOpenFlptm?.({ path: item.path })
      if (res?.status === 'ok' && res.bytes) {
        await openBytes(res.bytes, res.fileName || item.fileName || 'replay.flptm', item.path)
      } else if (res?.status === 'missing') {
        setError(t('picker.flptmMissing', 'File not found — it may have been moved or deleted.'))
      } else if (res?.status !== 'cancelled') {
        setError(res?.message || t('picker.flptmOpenError', 'Could not read .flptm replay file.'))
      }
    } catch (err) {
      setError(err?.message || t('picker.flptmOpenError', 'Could not read .flptm replay file.'))
    } finally {
      setBusy(false)
    }
  }

  const removeRecent = (pathToRemove) => {
    persistRecents(recents.filter((r) => r.path !== pathToRemove))
  }

  return (
    <>
      <div className="picker-main-head">
        <span className="picker-kicker">{t('picker.navPentimento', 'Pentimento')}</span>
        <h2 className="picker-title">{t('picker.replayTitle', 'Watch a writing replay')}</h2>
      </div>

      <input
        ref={fileInputRef}
        type="file"
        accept=".flptm"
        style={{ display: 'none' }}
        onChange={(e) => {
          const f = e.target.files?.[0]
          e.target.value = ''
          if (f) openFromFileInput(f)
        }}
      />

      <div
        className={`picker-drop reviewer-home-drop ${dropActive ? 'is-active' : ''}`}
        onDragOver={(e) => { e.preventDefault(); setDropActive(true) }}
        onDragLeave={() => setDropActive(false)}
        onDrop={(e) => {
          e.preventDefault()
          setDropActive(false)
          const file = e.dataTransfer?.files?.[0]
          if (file) handleDropFile(file)
        }}
      >
        <div className="picker-drop-title">{t('picker.flptmDrop', 'Drop a .flptm file here')}</div>
        <button
          type="button"
          className="picker-primary"
          disabled={busy}
          onClick={handleBrowse}
        >
          {busy
            ? t('picker.flptmLoading', 'Opening replay…')
            : t('picker.flptmBrowse', 'Open .flptm file')}
        </button>
        {error && <div className="picker-drop-hint" style={{ color: 'var(--accent-red)' }}>{error}</div>}
      </div>

      {recents.length > 0 && (
        <div className="reviewer-home-list">
          <span className="picker-kicker">{t('picker.recentReplays', 'Recently opened')}</span>
          {recents.map((r) => {
            const badge = modeBadge(r.mode, t)
            const scopeLabel = r.chapterTitle
              ? r.chapterTitle
              : (r.chapterCount > 1 ? t('picker.flptmChapters', '{{n}} chapters', { n: r.chapterCount }) : null)
            return (
              <div key={r.path} className="reviewer-home-row">
                <button type="button" className="reviewer-home-open" onClick={() => openRecent(r)} disabled={busy}>
                  <span className="reviewer-home-title" style={{ display: 'inline-flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <span>{r.title || r.fileName || t('pentimento.untitled', 'Untitled')}</span>
                    <span style={{
                      fontFamily: 'var(--font-mono)',
                      fontSize: 10,
                      padding: '1px 6px',
                      borderRadius: 3,
                      fontWeight: 500,
                      ...badge.style,
                    }}>
                      {badge.label}
                    </span>
                  </span>
                  <span className="reviewer-home-meta">
                    {[
                      scopeLabel,
                      r.sessions > 0 ? `${r.sessions} ${t('pentimento.sessions', 'sessions')}` : null,
                      r.wordsFinal > 0 ? `${r.wordsFinal.toLocaleString()} ${t('history.words', 'words')}` : null,
                      r.lastOpened ? t('picker.flptmLastOpened', 'opened {{date}}', { date: fmtDate(r.lastOpened) }) : null,
                    ].filter(Boolean).join(' · ')}
                  </span>
                </button>
                <button
                  type="button"
                  className="picker-ghost-btn"
                  onClick={() => removeRecent(r.path)}
                  disabled={busy}
                >
                  {t('picker.removeRecent', 'Remove')}
                </button>
              </div>
            )
          })}
        </div>
      )}
    </>
  )
}
