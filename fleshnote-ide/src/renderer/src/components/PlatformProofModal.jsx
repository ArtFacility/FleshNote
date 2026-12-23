import { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { findSimilarProofs } from '../utils/platformSync'
import { maybeOpenPlatformAction } from '../utils/platformErrors'

const mono = { fontFamily: 'var(--font-mono)' }

const inputStyle = {
  width: '100%',
  padding: '8px 10px',
  backgroundColor: 'var(--bg-elevated)',
  border: '1px solid var(--border-subtle)',
  borderRadius: 0,
  color: 'var(--text-primary)',
  fontFamily: 'var(--font-sans)',
  fontSize: '13px',
  boxSizing: 'border-box',
  outline: 'none',
}

function formatProofDate(raw) {
  if (!raw || typeof raw !== 'string') return ''
  const ms = Date.parse(raw)
  if (!Number.isFinite(ms)) return ''
  try {
    return new Date(ms).toLocaleDateString()
  } catch {
    return ''
  }
}

export default function PlatformProofModal({
  isOpen,
  onClose,
  projectPath,
  projectTitle,
  selectedChapters = [],
  chapterIdsPayload,
  flptmMode = 'replay',
  defaultFilename = 'replay.flptm',
  onUploadedPublicUrl,
}) {
  const { t } = useTranslation()

  const [status, setStatus] = useState(null)
  const [authBusy, setAuthBusy] = useState('idle')
  const [authError, setAuthError] = useState('')

  const [loadingProofs, setLoadingProofs] = useState(false)
  const [proofsError, setProofsError] = useState('')
  const [pool, setPool] = useState(null)
  const [similar, setSimilar] = useState([])

  const [modeChoice, setModeChoice] = useState('new') // 'replace' | 'new'
  const [replaceTargetId, setReplaceTargetId] = useState('')
  const [linkActive, setLinkActive] = useState(false)
  const [onProfile, setOnProfile] = useState(false)

  const [uploading, setUploading] = useState(false)
  const [uploadError, setUploadError] = useState('')
  const [uploadResult, setUploadResult] = useState(null)
  const [copied, setCopied] = useState(false)

  const copyTimerRef = useRef(null)

  const selectedChapterTitles = useMemo(
    () => (selectedChapters || []).map((ch) => ch.title || `Chapter ${ch.chapter_number}`),
    [selectedChapters]
  )

  const applyReplaceDefaults = (matchList, targetId) => {
    const target = matchList.find((m) => String(m.proof?.id) === String(targetId))?.proof
    if (target?.link_active) {
      setLinkActive(true)
      setOnProfile(Boolean(target?.on_profile))
    } else {
      setLinkActive(false)
      setOnProfile(false)
    }
  }

  const loadProofs = async (isAlive = () => true) => {
    if (!window.api.platformListProofs) {
      setPool(null)
      setSimilar([])
      setModeChoice('new')
      setReplaceTargetId('')
      setLinkActive(false)
      setOnProfile(false)
      return
    }
    setLoadingProofs(true)
    setProofsError('')
    try {
      const res = await window.api.platformListProofs()
      if (!isAlive()) return
      if (res?.status !== 'ok') {
        maybeOpenPlatformAction(res, status?.base_url)
        setProofsError(res?.message || t('platformProof.loadProofsFailed', 'Could not load replays.'))
        setPool(null)
        setSimilar([])
        return
      }
      setPool(res.pool || null)
      const matches = findSimilarProofs(res.proofs || [], projectTitle, selectedChapterTitles)
      setSimilar(matches)
      if (matches.length > 0) {
        const top = matches[0]
        const initialMode = top.reason === 'same_chapters' ? 'replace' : 'new'
        const topId = String(top.proof.id)
        setModeChoice(initialMode)
        setReplaceTargetId(topId)
        if (initialMode === 'replace') {
          applyReplaceDefaults(matches, topId)
        } else {
          setLinkActive(false)
          setOnProfile(false)
        }
      } else {
        setModeChoice('new')
        setReplaceTargetId('')
        setLinkActive(false)
        setOnProfile(false)
      }
    } catch (e) {
      if (isAlive()) {
        setProofsError(e?.message || t('platformProof.loadProofsFailed', 'Could not load replays.'))
      }
    } finally {
      if (isAlive()) setLoadingProofs(false)
    }
  }

  useEffect(() => {
    if (!isOpen) return
    let alive = true

    setAuthError('')
    setProofsError('')
    setUploadError('')
    setUploadResult(null)
    setCopied(false)

    ;(async () => {
      try {
        const st = await window.api.platformGetStatus?.()
        if (!alive) return
        setStatus(st || { logged_in: false })
        if (st?.logged_in) {
          await loadProofs(() => alive)
        }
      } catch {
        if (alive) setStatus({ logged_in: false })
      }
    })()

    return () => {
      alive = false
      if (copyTimerRef.current) {
        clearTimeout(copyTimerRef.current)
        copyTimerRef.current = null
      }
    }
  }, [isOpen, projectPath, projectTitle, flptmMode, defaultFilename])

  if (!isOpen) return null

  const handleLogin = async () => {
    if (authBusy !== 'idle') return
    setAuthBusy('waiting')
    setAuthError('')
    try {
      const res = await window.api.platformLogin?.()
      if (res?.status === 'ok') {
        const st = await window.api.platformGetStatus?.()
        setStatus(st || { logged_in: true, user: res.user, base_url: res.base_url })
        await loadProofs()
      } else if (res?.status && res.status !== 'cancelled') {
        maybeOpenPlatformAction(res, status?.base_url)
        setAuthError(
          res.message ||
            (res.status === 'timeout'
              ? t('picker.accountTimeout', 'Sign-in timed out.')
              : t('picker.accountLoginFailed', 'Sign-in failed.'))
        )
      }
    } catch (e) {
      setAuthError(e?.message || t('picker.accountLoginFailed', 'Sign-in failed.'))
    } finally {
      setAuthBusy('idle')
    }
  }

  const handleCancelLogin = async () => {
    try {
      await window.api.platformCancelLogin?.()
    } catch { /* noop */ }
    setAuthBusy('idle')
  }

  const handleUpload = async () => {
    if (uploading || loadingProofs || selectedChapters.length === 0) return
    setUploading(true)
    setUploadError('')
    setUploadResult(null)
    setCopied(false)
    try {
      const res = await window.api.platformPublishFlptm?.({
        project_path: projectPath,
        chapter_ids: chapterIdsPayload,
        mode: flptmMode,
        filename: defaultFilename,
        link_active: linkActive,
        on_profile: onProfile,
        replace_proof_id: modeChoice === 'replace' && replaceTargetId ? replaceTargetId : null,
      })
      if (res?.status !== 'ok') {
        maybeOpenPlatformAction(res, status?.base_url)
        setUploadError(res?.message || t('platformProof.uploadFailed', 'Upload failed.'))
        return
      }
      const publicUrl = res.public_url || res.proof?.public_url || ''
      const dashboardUrl = res.url || res.proof?.url || ''
      if (publicUrl) {
        onUploadedPublicUrl?.(publicUrl)
      }
      setUploadResult({
        replaced: Boolean(res.replaced),
        alreadyUploaded: Boolean(res.already_uploaded),
        publicUrl,
        dashboardUrl,
      })
    } catch (e) {
      setUploadError(e?.message || t('platformProof.uploadFailed', 'Upload failed.'))
    } finally {
      setUploading(false)
    }
  }

  const handleCopyShareLink = async () => {
    if (!uploadResult?.publicUrl) return
    try {
      await navigator.clipboard?.writeText(uploadResult.publicUrl)
      setCopied(true)
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current)
      copyTimerRef.current = setTimeout(() => setCopied(false), 2000)
    } catch { /* ignore clipboard errors */ }
  }

  const proofModeLabels = {
    replay: t('pentimento.flptmModeReplay', 'Compact Replay'),
    censored: t('pentimento.flptmModeCensored', 'Censored Runes'),
    verifiable: t('pentimento.flptmModeVerifiable', 'Verifiable Full'),
    censored_verifiable: t('pentimento.flptmModeCensoredVerifiable', 'Censored + Receipts'),
  }

  const statusText = uploadResult
    ? uploadResult.replaced
      ? t('platformProof.replacedSuccess', 'Replaced existing replay')
      : uploadResult.alreadyUploaded
        ? t('platformProof.alreadyUploaded', 'Already uploaded')
        : t('platformProof.uploadedSuccess', 'Uploaded')
    : ''

  return (
    <div
      className="popup-overlay"
      onClick={onClose}
      style={{ zIndex: 10050 }}
    >
      <div
        className="popup-panel"
        onClick={(e) => e.stopPropagation()}
        style={{
          width: 500,
          maxWidth: '92vw',
          maxHeight: '84vh',
          display: 'flex',
          flexDirection: 'column',
          borderRadius: 0,
          backgroundColor: 'var(--bg-elevated)',
          border: '1px solid var(--border-subtle)',
        }}
      >
        <div className="popup-header" style={{ padding: '16px 20px', borderBottom: '1px solid var(--border-subtle)', marginBottom: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
            <span style={{ color: 'var(--accent-amber)', ...mono, fontSize: 12, fontWeight: 600, letterSpacing: '0.08em', textTransform: 'uppercase' }}>
              {t('platformProof.title', 'Upload replay to fleshnote.org')}
            </span>
            {status?.logged_in && (status.user?.handle || status.user?.username) && (
              <span style={{ color: 'var(--text-tertiary)', fontSize: 11, ...mono }}>
                @{status.user?.handle || status.user?.username}
              </span>
            )}
          </div>
          <button type="button" className="popup-close" onClick={onClose} aria-label={t('common.close', 'Close')}>&times;</button>
        </div>

        <div style={{ flex: 1, overflowY: 'auto', padding: '18px 20px', display: 'flex', flexDirection: 'column', gap: 14 }}>
          {!status?.logged_in ? (
            <div style={{ padding: 16, backgroundColor: 'var(--bg-surface)', border: '1px solid var(--border-subtle)', display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div style={{ color: 'var(--text-primary)', fontSize: 13 }}>
                {t('platformProof.loginPrompt', 'Sign in to app.fleshnote.org to upload replays.')}
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                {authBusy === 'waiting' ? (
                  <>
                    <span style={{ color: 'var(--text-tertiary)', fontSize: 11, ...mono }}>
                      {t('picker.accountWaiting', 'Waiting for browser…')}
                    </span>
                    <button
                      type="button"
                      onClick={handleCancelLogin}
                      style={{
                        padding: '8px 14px',
                        backgroundColor: 'transparent',
                        border: '1px solid var(--border-subtle)',
                        borderRadius: 0,
                        color: 'var(--text-secondary)',
                        cursor: 'pointer',
                        ...mono,
                        fontSize: 11,
                        textTransform: 'uppercase',
                      }}
                    >
                      {t('common.cancel', 'Cancel')}
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    onClick={handleLogin}
                    style={{
                      padding: '9px 16px',
                      backgroundColor: 'var(--accent-amber)',
                      border: 'none',
                      borderRadius: 0,
                      color: 'var(--bg-deep)',
                      cursor: 'pointer',
                      ...mono,
                      fontSize: 11,
                      fontWeight: 600,
                      textTransform: 'uppercase',
                      letterSpacing: '0.06em',
                    }}
                  >
                    {t('platformProof.loginBtn', 'Log in to fleshnote.org')}
                  </button>
                )}
              </div>
              {authError && (
                <div role="alert" style={{ color: 'var(--accent-red)', fontSize: 11, ...mono }}>{authError}</div>
              )}
            </div>
          ) : (
            <>
              <div style={{ padding: '10px 12px', backgroundColor: 'var(--bg-surface)', border: '1px solid var(--border-subtle)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontSize: 12, color: 'var(--text-primary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {projectTitle}
                  </div>
                  <div style={{ fontSize: 11, color: 'var(--text-tertiary)', ...mono, marginTop: 2 }}>
                    {proofModeLabels[flptmMode] || flptmMode} · {selectedChapters.length}
                  </div>
                </div>
                {pool && pool.used != null && pool.limit != null && (
                  <div style={{ fontSize: 10, color: 'var(--text-tertiary)', ...mono, flexShrink: 0 }}>
                    {t('platformProof.monthlyLimit', 'Monthly limit: {{used}} / {{limit}}', {
                      used: pool.used,
                      limit: pool.limit,
                    })}
                  </div>
                )}
              </div>

              {loadingProofs && (
                <div style={{ color: 'var(--text-tertiary)', fontSize: 11, ...mono }}>
                  {t('platformProof.loadingProofs', 'Checking existing replays…')}
                </div>
              )}

              {proofsError && (
                <div role="alert" style={{ color: 'var(--accent-red)', fontSize: 11, ...mono }}>
                  {proofsError}
                </div>
              )}

              {!loadingProofs && similar.length > 0 && (
                <div style={{ padding: 12, backgroundColor: 'var(--bg-surface)', border: '1px solid var(--accent-amber)', display: 'flex', flexDirection: 'column', gap: 10 }}>
                  <div style={{ color: 'var(--accent-amber)', fontSize: 11, ...mono, textTransform: 'uppercase', letterSpacing: '0.06em' }}>
                    {t('platformProof.similarFound', 'Similar replay already on fleshnote.org')}
                  </div>

                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4, maxHeight: 110, overflowY: 'auto' }}>
                    {similar.map(({ proof }) => {
                      const dateStr = formatProofDate(proof.uploaded_at || proof.created_at)
                      const modeLabel = proofModeLabels[proof.mode] || proof.mode || ''
                      return (
                        <div
                          key={proof.id}
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: 8,
                            padding: '5px 8px',
                            backgroundColor: 'var(--bg-deep)',
                            border: '1px solid var(--border-subtle)',
                            fontSize: 11,
                          }}
                        >
                          <span style={{ color: 'var(--text-primary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {proof.title || proof.filename || proof.id}
                          </span>
                          <span style={{ color: 'var(--text-tertiary)', ...mono, fontSize: 10, flexShrink: 0 }}>
                            {[modeLabel, dateStr].filter(Boolean).join(' · ')}
                          </span>
                        </div>
                      )
                    })}
                  </div>

                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', fontSize: 12, color: 'var(--text-primary)' }}>
                      <input
                        type="radio"
                        name="proof-upload-mode"
                        checked={modeChoice === 'replace'}
                        onChange={() => {
                          setModeChoice('replace')
                          const targetId = replaceTargetId || String(similar[0].proof.id)
                          setReplaceTargetId(targetId)
                          applyReplaceDefaults(similar, targetId)
                        }}
                        style={{ accentColor: 'var(--accent-amber)' }}
                      />
                      <span>{t('platformProof.replaceExisting', 'Replace existing replay')}</span>
                    </label>

                    {modeChoice === 'replace' && similar.length > 1 && (
                      <div style={{ paddingInlineStart: 22 }}>
                        <select
                          value={replaceTargetId}
                          onChange={(e) => {
                            const nextId = e.target.value
                            setReplaceTargetId(nextId)
                            applyReplaceDefaults(similar, nextId)
                          }}
                          style={{ ...inputStyle, fontSize: 12 }}
                        >
                          {similar.map(({ proof }) => {
                            const dateStr = formatProofDate(proof.uploaded_at || proof.created_at)
                            const modeLabel = proofModeLabels[proof.mode] || proof.mode || ''
                            return (
                              <option key={proof.id} value={String(proof.id)}>
                                {[proof.title || proof.filename || proof.id, modeLabel, dateStr].filter(Boolean).join(' · ')}
                              </option>
                            )
                          })}
                        </select>
                      </div>
                    )}

                    <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', fontSize: 12, color: 'var(--text-primary)' }}>
                      <input
                        type="radio"
                        name="proof-upload-mode"
                        checked={modeChoice === 'new'}
                        onChange={() => {
                          setModeChoice('new')
                          setLinkActive(false)
                          setOnProfile(false)
                        }}
                        style={{ accentColor: 'var(--accent-amber)' }}
                      />
                      <span>{t('platformProof.uploadSeparate', 'Upload as separate replay')}</span>
                    </label>
                  </div>
                </div>
              )}

              {/* Sharing options */}
              <div style={{ padding: 12, backgroundColor: 'var(--bg-surface)', border: '1px solid var(--border-subtle)', display: 'flex', flexDirection: 'column', gap: 10 }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', fontSize: 12, color: 'var(--text-primary)' }}>
                  <input
                    type="checkbox"
                    checked={linkActive}
                    onChange={(e) => {
                      const next = e.target.checked
                      setLinkActive(next)
                      if (!next) setOnProfile(false)
                    }}
                    style={{ accentColor: 'var(--accent-amber)' }}
                  />
                  <span>{t('platformProof.publicShareLink', 'Public share link')}</span>
                </label>

                <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', fontSize: 12, color: 'var(--text-primary)' }}>
                  <input
                    type="checkbox"
                    checked={onProfile}
                    onChange={(e) => {
                      const next = e.target.checked
                      setOnProfile(next)
                      if (next) setLinkActive(true)
                    }}
                    style={{ accentColor: 'var(--accent-amber)' }}
                  />
                  <span>{t('platformProof.showOnProfile', 'Show on profile')}</span>
                </label>
              </div>

              {uploadError && (
                <div role="alert" style={{ color: 'var(--accent-red)', fontSize: 11, ...mono }}>
                  {uploadError}
                </div>
              )}

              {uploadResult && (
                <div
                  role="status"
                  style={{
                    padding: 12,
                    backgroundColor: 'var(--bg-deep)',
                    border: '1px solid var(--accent-green)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 8,
                  }}
                >
                  <div style={{ color: 'var(--accent-green)', fontSize: 12, ...mono }}>
                    {statusText}
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
                    {uploadResult.publicUrl && (
                      <button
                        type="button"
                        onClick={handleCopyShareLink}
                        style={{
                          background: 'none',
                          border: '1px solid var(--border-subtle)',
                          padding: '4px 10px',
                          color: copied ? 'var(--accent-green)' : 'var(--text-primary)',
                          cursor: 'pointer',
                          fontSize: 11,
                          ...mono,
                        }}
                      >
                        {copied
                          ? t('platformProof.copied', 'Copied')
                          : t('platformProof.copyShareLink', 'Copy share link')}
                      </button>
                    )}
                    {uploadResult.publicUrl && (
                      <button
                        type="button"
                        onClick={() => window.api.platformOpenUrl?.(uploadResult.publicUrl)}
                        style={{
                          background: 'none',
                          border: 'none',
                          padding: 0,
                          color: 'var(--accent-amber)',
                          textDecoration: 'underline',
                          cursor: 'pointer',
                          fontSize: 11,
                          ...mono,
                        }}
                      >
                        {t('platformProof.openSharePage', 'Open share page')}
                      </button>
                    )}
                    {uploadResult.dashboardUrl && (
                      <button
                        type="button"
                        onClick={() => window.api.platformOpenUrl?.(uploadResult.dashboardUrl)}
                        style={{
                          background: 'none',
                          border: 'none',
                          padding: 0,
                          color: 'var(--text-secondary)',
                          textDecoration: 'underline',
                          cursor: 'pointer',
                          fontSize: 11,
                          ...mono,
                        }}
                      >
                        {t('platformProof.openDashboard', 'Open in dashboard')}
                      </button>
                    )}
                  </div>
                </div>
              )}
            </>
          )}
        </div>

        <div style={{ padding: '14px 20px', borderTop: '1px solid var(--border-subtle)', backgroundColor: 'var(--bg-surface)', display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
          <button
            type="button"
            onClick={onClose}
            style={{
              padding: '9px 14px',
              backgroundColor: 'transparent',
              border: '1px solid var(--border-subtle)',
              borderRadius: 0,
              color: 'var(--text-secondary)',
              cursor: 'pointer',
              ...mono,
              fontSize: 11,
              textTransform: 'uppercase',
            }}
          >
            {t('common.close', 'Close')}
          </button>
          {status?.logged_in && (
            <button
              type="button"
              disabled={uploading || loadingProofs || selectedChapters.length === 0}
              onClick={handleUpload}
              style={{
                padding: '9px 18px',
                backgroundColor: (uploading || loadingProofs || selectedChapters.length === 0) ? 'var(--bg-elevated)' : 'var(--accent-amber)',
                border: 'none',
                borderRadius: 0,
                color: (uploading || loadingProofs || selectedChapters.length === 0) ? 'var(--text-tertiary)' : 'var(--bg-deep)',
                cursor: (uploading || loadingProofs || selectedChapters.length === 0) ? 'not-allowed' : 'pointer',
                ...mono,
                fontSize: 11,
                fontWeight: 600,
                textTransform: 'uppercase',
                letterSpacing: '0.06em',
              }}
            >
              {uploading
                ? t('platformProof.uploadingBtn', 'Uploading…')
                : t('platformProof.uploadBtn', 'Upload replay')}
            </button>
          )}
        </div>
      </div>
    </div>
  )
}
