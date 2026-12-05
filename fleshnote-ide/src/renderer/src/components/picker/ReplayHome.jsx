import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { decodeFlptm, verifyFlptmPayload } from '../../utils/flptmFormat'

export default function ReplayHome({ onOpenFlptm }) {
  const { t } = useTranslation()
  const fileInputRef = useRef(null)
  const [dropActive, setDropActive] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)

  const openFile = async (file) => {
    if (!file || busy) return
    setError(null)
    setBusy(true)
    try {
      const buf = await file.arrayBuffer()
      const payload = await decodeFlptm(buf)
      const verification = payload.mode === 'verifiable'
        ? await verifyFlptmPayload(payload)
        : null
      onOpenFlptm?.({ payload, fileName: file.name, verification })
    } catch (err) {
      setError(err?.message || t('picker.flptmOpenError', 'Could not read .flptm replay file.'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <div className="picker-main-head">
        <span className="picker-kicker">{t('picker.navPentimento', 'Pentimento')}</span>
        <h2 className="picker-title">{t('picker.replayTitle', 'Watch a writing replay')}</h2>
        <p className="picker-sub">
          {t('picker.replaySub', 'Open a shared .flptm replay file to watch how a chapter or book was written — no project database required.')}
        </p>
      </div>

      <input
        ref={fileInputRef}
        type="file"
        accept=".flptm"
        style={{ display: 'none' }}
        onChange={(e) => {
          const f = e.target.files?.[0]
          e.target.value = ''
          if (f) openFile(f)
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
          if (file) openFile(file)
        }}
      >
        <div className="picker-drop-title">{t('picker.flptmDrop', 'Drop a .flptm file here')}</div>
        <div className="picker-drop-hint">
          {t('picker.flptmDropHint', 'Supports Compact Replay, Censored Runes, and Verifiable Proof packages.')}
        </div>
        <button
          type="button"
          className="picker-primary"
          disabled={busy}
          onClick={() => fileInputRef.current?.click()}
        >
          {busy
            ? t('picker.flptmLoading', 'Opening replay…')
            : t('picker.flptmBrowse', 'Open .flptm file')}
        </button>
        {error && <div className="picker-drop-hint" style={{ color: 'var(--accent-red)' }}>{error}</div>}
      </div>

      <div style={{
        display: 'grid',
        gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
        gap: 12,
        marginTop: 18,
      }}>
        {[
          {
            title: t('pentimento.flptmModeReplay', 'Compact Replay'),
            desc: t('picker.flptmCardReplay', 'Plays word-by-word typing speeds, focus mode themes, and Kamikaze explosions.'),
          },
          {
            title: t('pentimento.flptmModeCensored', 'Censored Runes'),
            desc: t('picker.flptmCardCensored', 'Draft cuts and scrapped twists appear as Old Hungarian runes until final text lands.'),
          },
          {
            title: t('pentimento.flptmModeVerifiable', 'Verifiable Proof'),
            desc: t('picker.flptmCardVerifiable', 'Checks embedded SHA-256 session chains directly in the player.'),
          },
        ].map((card) => (
          <div
            key={card.title}
            style={{
              background: 'var(--bg-surface)',
              border: '1px solid var(--border-subtle)',
              padding: 14,
              display: 'flex',
              flexDirection: 'column',
              gap: 6,
            }}
          >
            <div style={{ fontFamily: 'var(--font-mono)', fontSize: 11, fontWeight: 600, color: 'var(--accent-amber)' }}>
              {card.title}
            </div>
            <div style={{ fontSize: 12, lineHeight: 1.45, color: 'var(--text-secondary)' }}>
              {card.desc}
            </div>
          </div>
        ))}
      </div>
    </>
  )
}
