import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { editorHtmlToFolioBody } from '../utils/folioBody'

const FALLBACK_GENRES = [
  'fantasy', 'science_fiction', 'romance', 'mystery', 'thriller', 'horror',
  'literary', 'historical', 'adventure', 'action', 'comedy', 'drama',
  'slice_of_life', 'dystopian', 'paranormal', 'urban_fantasy', 'litrpg',
  'cozy', 'coming_of_age', 'contemporary', 'western', 'war', 'satire',
  'fairy_tale', 'childrens', 'non_fiction',
]

const FALLBACK_FORMATS = ['novel', 'novella', 'short_story', 'serial', 'poetry', 'script', 'other']

const PROOF_MODES = ['verifiable', 'censored_verifiable', 'replay']

function normalizeOption(item) {
  if (typeof item === 'string') {
    const label = item.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase())
    return { id: item, label }
  }
  const id = item?.id ?? ''
  return { id, label: item?.label || id }
}

function parsePlatformLink(raw) {
  if (!raw) return { work_id: '', entries: {} }
  try {
    const obj = typeof raw === 'string' ? JSON.parse(raw) : raw
    if (obj && typeof obj === 'object') {
      return {
        work_id: obj.work_id ? String(obj.work_id) : '',
        entries: obj.entries && typeof obj.entries === 'object' ? obj.entries : {},
      }
    }
  } catch { /* ignore malformed config */ }
  return { work_id: '', entries: {} }
}

function slugify(s) {
  return (s || 'fleshnote').replace(/[^\w-]+/g, '_').replace(/^_+|_+$/g, '') || 'fleshnote'
}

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

const labelStyle = {
  color: 'var(--text-tertiary)',
  fontSize: '10px',
  ...mono,
  textTransform: 'uppercase',
  letterSpacing: '0.08em',
  display: 'block',
  marginBottom: 5,
}

export default function PlatformPublishModal({
  isOpen,
  onClose,
  projectPath,
  projectConfig,
  projectTitle,
  selectedChapters = [],
  defaultFlptmMode = 'verifiable',
}) {
  const { t } = useTranslation()

  const [status, setStatus] = useState(null)
  const [authBusy, setAuthBusy] = useState('idle')
  const [authError, setAuthError] = useState('')

  const [loadingWorks, setLoadingWorks] = useState(false)
  const [works, setWorks] = useState([])
  const [taxonomy, setTaxonomy] = useState(null)
  const [worksError, setWorksError] = useState('')

  const [savedLink, setSavedLink] = useState(() => parsePlatformLink(projectConfig?.platform_link))
  const [workMode, setWorkMode] = useState('new') // 'existing' | 'new'
  const [selectedWorkId, setSelectedWorkId] = useState('')

  const [newTitle, setNewTitle] = useState(projectTitle || '')
  const [newGenre, setNewGenre] = useState('fantasy')
  const [newFormat, setNewFormat] = useState('novel')
  const [newLang, setNewLang] = useState(projectConfig?.story_language || 'en')

  const [attachProof, setAttachProof] = useState(false)
  const [flptmMode, setFlptmMode] = useState(
    PROOF_MODES.includes(defaultFlptmMode) ? defaultFlptmMode : 'verifiable'
  )

  const [publishing, setPublishing] = useState(false)
  const [publishError, setPublishError] = useState('')
  const [publishResult, setPublishResult] = useState(null)

  const genreOptions = useMemo(() => {
    const raw = taxonomy?.genres?.length ? taxonomy.genres : FALLBACK_GENRES
    return raw.map(normalizeOption)
  }, [taxonomy])

  const formatOptions = useMemo(() => {
    const raw = taxonomy?.formats?.length ? taxonomy.formats : FALLBACK_FORMATS
    return raw.map(normalizeOption)
  }, [taxonomy])

  const languageOptions = useMemo(() => {
    if (!taxonomy?.languages?.length) return null
    return taxonomy.languages.map(normalizeOption)
  }, [taxonomy])

  const loadWorksAndTaxonomy = async (linkData, isAlive = () => true) => {
    setLoadingWorks(true)
    setWorksError('')
    try {
      const res = await window.api.platformListWorks?.()
      if (!isAlive()) return
      if (res?.status !== 'ok') {
        setWorksError(res?.message || t('platformPublish.loadWorksFailed', 'Could not load projects.'))
        return
      }
      const list = Array.isArray(res.works) ? res.works : []
      setWorks(list)
      setTaxonomy(res.taxonomy || null)

      const genres = (res.taxonomy?.genres?.length ? res.taxonomy.genres : FALLBACK_GENRES).map(normalizeOption)
      if (genres.length > 0 && !genres.some((g) => g.id === newGenre)) {
        setNewGenre(genres[0].id)
      }
      const formats = (res.taxonomy?.formats?.length ? res.taxonomy.formats : FALLBACK_FORMATS).map(normalizeOption)
      if (formats.length > 0 && !formats.some((f) => f.id === newFormat)) {
        setNewFormat(formats.some((f) => f.id === 'novel') ? 'novel' : formats[0].id)
      }

      const linkedId = linkData?.work_id
      if (linkedId && list.some((w) => String(w.id) === String(linkedId))) {
        setWorkMode('existing')
        setSelectedWorkId(String(linkedId))
      } else if (list.length > 0) {
        setWorkMode('existing')
        setSelectedWorkId(String(list[0].id))
      } else {
        setWorkMode('new')
        setSelectedWorkId('')
      }
    } catch (e) {
      if (isAlive()) setWorksError(e?.message || t('platformPublish.loadWorksFailed', 'Could not load projects.'))
    } finally {
      if (isAlive()) setLoadingWorks(false)
    }
  }

  useEffect(() => {
    if (!isOpen) return
    let alive = true

    setAuthError('')
    setWorksError('')
    setPublishError('')
    setPublishResult(null)
    setNewTitle(projectTitle || '')
    setNewLang(projectConfig?.story_language || 'en')
    setFlptmMode(PROOF_MODES.includes(defaultFlptmMode) ? defaultFlptmMode : 'verifiable')

    ;(async () => {
      let currentLink = parsePlatformLink(projectConfig?.platform_link)
      try {
        const freshCfg = await window.api.getProjectConfig?.(projectPath)
        if (freshCfg?.platform_link !== undefined) {
          currentLink = parsePlatformLink(freshCfg.platform_link)
        }
      } catch { /* fallback to prop */ }
      if (!alive) return
      setSavedLink(currentLink)

      try {
        const st = await window.api.platformGetStatus?.()
        if (!alive) return
        setStatus(st || { logged_in: false })
        if (st?.logged_in) {
          await loadWorksAndTaxonomy(currentLink, () => alive)
        }
      } catch {
        if (alive) setStatus({ logged_in: false })
      }
    })()

    return () => { alive = false }
  }, [isOpen, projectPath])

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
        await loadWorksAndTaxonomy(savedLink)
      } else if (res?.status && res.status !== 'cancelled') {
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

  const handlePublish = async () => {
    if (publishing || selectedChapters.length === 0) return
    if (workMode === 'new' && !newTitle.trim()) {
      setPublishError(t('platformPublish.titleRequired', 'Enter a project title.'))
      return
    }
    if (workMode === 'existing' && !selectedWorkId) {
      setPublishError(t('platformPublish.selectWorkRequired', 'Select a project.'))
      return
    }

    setPublishing(true)
    setPublishError('')
    setPublishResult(null)

    try {
      let targetWorkId = selectedWorkId

      if (workMode === 'new') {
        const created = await window.api.platformCreateWork?.({
          title: newTitle.trim(),
          genre_main: newGenre,
          language: newLang.trim() || 'en',
          format: newFormat,
        })
        if (created?.status !== 'ok' || !created?.work?.id) {
          setPublishError(created?.message || t('platformPublish.createWorkFailed', 'Could not create project.'))
          return
        }
        targetWorkId = String(created.work.id)
        setWorks((prev) => [created.work, ...prev])
        setWorkMode('existing')
        setSelectedWorkId(targetWorkId)
      }

      const isSameLinkedWork = savedLink.work_id && String(savedLink.work_id) === String(targetWorkId)
      const entriesPayload = []

      for (const ch of selectedChapters) {
        const loaded = await window.api.loadChapterContent?.(projectPath, ch.id)
        const body = editorHtmlToFolioBody(loaded?.content || '')
        const existingEntryId = isSameLinkedWork ? savedLink.entries?.[String(ch.id)] : null
        entriesPayload.push({
          local_id: ch.id,
          entry_id: existingEntryId || null,
          title: ch.title || `Chapter ${ch.chapter_number}`,
          body,
        })
      }

      const filename = `${slugify(projectTitle)}_${flptmMode}.flptm`
      const pubRes = await window.api.platformPublishChapters?.({
        project_path: projectPath,
        work_id: targetWorkId,
        entries: entriesPayload,
        attach_proof: attachProof,
        flptm_mode: flptmMode,
        filename,
      })

      if (pubRes?.status !== 'ok') {
        setPublishError(pubRes?.message || t('platformPublish.publishFailed', 'Publish failed.'))
        return
      }

      const finalWorkId = String(pubRes.work_id || targetWorkId)
      const mergedEntries = savedLink.work_id === finalWorkId ? { ...savedLink.entries } : {}
      for (const item of pubRes.entries || []) {
        if (item?.local_id != null && item?.entry_id) {
          mergedEntries[String(item.local_id)] = item.entry_id
        }
      }
      const nextLink = { work_id: finalWorkId, entries: mergedEntries }
      await window.api.updateProjectConfig?.(projectPath, 'platform_link', JSON.stringify(nextLink), 'json')
      setSavedLink(nextLink)

      const warnings = (pubRes.entries || []).map((e) => e?.warning).filter(Boolean)
      setPublishResult({
        workUrl: pubRes.work_url || '',
        proofUrl: pubRes.proof_url || pubRes.proof?.url || '',
        count: (pubRes.entries || entriesPayload).length,
        warning: warnings[0] || '',
      })
    } catch (e) {
      setPublishError(e?.message || t('platformPublish.publishFailed', 'Publish failed.'))
    } finally {
      setPublishing(false)
    }
  }

  const isSameLinkedWork = workMode === 'existing' && savedLink.work_id && String(savedLink.work_id) === String(selectedWorkId)
  const proofModeLabels = {
    verifiable: t('pentimento.flptmModeVerifiable', 'Verifiable Full'),
    censored_verifiable: t('pentimento.flptmModeCensoredVerifiable', 'Censored + Receipts'),
    replay: t('pentimento.flptmModeReplay', 'Compact Replay'),
  }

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
          width: 540,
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
              {t('platformPublish.title', 'Publish to fleshnote.org')}
            </span>
            {status?.logged_in && (status.user?.handle || status.user?.username) && (
              <span style={{ color: 'var(--text-tertiary)', fontSize: 11, ...mono }}>
                @{status.user?.handle || status.user?.username}
              </span>
            )}
          </div>
          <button type="button" className="popup-close" onClick={onClose} aria-label={t('common.close', 'Close')}>&times;</button>
        </div>

        <div style={{ flex: 1, overflowY: 'auto', padding: '18px 20px', display: 'flex', flexDirection: 'column', gap: 16 }}>
          {!status?.logged_in ? (
            <div style={{ padding: 16, backgroundColor: 'var(--bg-surface)', border: '1px solid var(--border-subtle)', display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div style={{ color: 'var(--text-primary)', fontSize: 13 }}>
                {t('platformPublish.loginPrompt', 'Sign in to app.fleshnote.org to publish drafts.')}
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
                    {t('platformPublish.loginBtn', 'Log in to fleshnote.org')}
                  </button>
                )}
              </div>
              {authError && (
                <div role="alert" style={{ color: 'var(--accent-red)', fontSize: 11, ...mono }}>{authError}</div>
              )}
            </div>
          ) : (
            <>
              {/* Target project */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div style={{ display: 'flex', gap: 8 }}>
                  <button
                    type="button"
                    disabled={works.length === 0 || loadingWorks}
                    onClick={() => setWorkMode('existing')}
                    style={{
                      flex: 1,
                      padding: '9px 12px',
                      backgroundColor: workMode === 'existing' ? 'var(--accent-amber-dim)' : 'var(--bg-surface)',
                      border: `1px solid ${workMode === 'existing' ? 'var(--accent-amber)' : 'var(--border-subtle)'}`,
                      borderRadius: 0,
                      color: works.length === 0 ? 'var(--text-tertiary)' : workMode === 'existing' ? 'var(--accent-amber)' : 'var(--text-secondary)',
                      cursor: works.length === 0 || loadingWorks ? 'not-allowed' : 'pointer',
                      opacity: works.length === 0 ? 0.5 : 1,
                      ...mono,
                      fontSize: 11,
                      textTransform: 'uppercase',
                    }}
                  >
                    {t('platformPublish.existingProject', 'Existing project')}
                  </button>
                  <button
                    type="button"
                    disabled={loadingWorks}
                    onClick={() => setWorkMode('new')}
                    style={{
                      flex: 1,
                      padding: '9px 12px',
                      backgroundColor: workMode === 'new' ? 'var(--accent-amber-dim)' : 'var(--bg-surface)',
                      border: `1px solid ${workMode === 'new' ? 'var(--accent-amber)' : 'var(--border-subtle)'}`,
                      borderRadius: 0,
                      color: workMode === 'new' ? 'var(--accent-amber)' : 'var(--text-secondary)',
                      cursor: loadingWorks ? 'not-allowed' : 'pointer',
                      ...mono,
                      fontSize: 11,
                      textTransform: 'uppercase',
                    }}
                  >
                    {t('platformPublish.newPrivateProject', 'New private project')}
                  </button>
                </div>

                {loadingWorks && (
                  <div style={{ color: 'var(--text-tertiary)', fontSize: 11, ...mono }}>
                    {t('platformPublish.loadingProjects', 'Loading projects…')}
                  </div>
                )}
                {worksError && (
                  <div role="alert" style={{ color: 'var(--accent-red)', fontSize: 11, ...mono }}>{worksError}</div>
                )}

                {!loadingWorks && workMode === 'existing' && works.length > 0 && (
                  <div>
                    <label style={labelStyle}>{t('platformPublish.projectLabel', 'Project')}</label>
                    <select
                      value={selectedWorkId}
                      onChange={(e) => setSelectedWorkId(e.target.value)}
                      style={inputStyle}
                    >
                      {works.map((w) => (
                        <option key={w.id} value={String(w.id)}>
                          {w.title}
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                {!loadingWorks && workMode === 'new' && (
                  <div style={{ padding: 12, backgroundColor: 'var(--bg-surface)', border: '1px solid var(--border-subtle)', display: 'flex', flexDirection: 'column', gap: 10 }}>
                    <div>
                      <label style={labelStyle}>{t('platformPublish.titleLabel', 'Title')}</label>
                      <input
                        type="text"
                        value={newTitle}
                        onChange={(e) => setNewTitle(e.target.value)}
                        style={inputStyle}
                      />
                    </div>
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 90px', gap: 8 }}>
                      <div>
                        <label style={labelStyle}>{t('platformPublish.genreLabel', 'Genre')}</label>
                        <select value={newGenre} onChange={(e) => setNewGenre(e.target.value)} style={inputStyle}>
                          {genreOptions.map((g) => (
                            <option key={g.id} value={g.id}>{g.label}</option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label style={labelStyle}>{t('platformPublish.formatLabel', 'Format')}</label>
                        <select value={newFormat} onChange={(e) => setNewFormat(e.target.value)} style={inputStyle}>
                          {formatOptions.map((f) => (
                            <option key={f.id} value={f.id}>{f.label}</option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label style={labelStyle}>{t('platformPublish.langLabel', 'Language')}</label>
                        {languageOptions ? (
                          <select value={newLang} onChange={(e) => setNewLang(e.target.value)} style={inputStyle}>
                            {languageOptions.map((l) => (
                              <option key={l.id} value={l.id}>{l.label}</option>
                            ))}
                          </select>
                        ) : (
                          <input
                            type="text"
                            maxLength={8}
                            value={newLang}
                            onChange={(e) => setNewLang(e.target.value)}
                            style={{ ...inputStyle, ...mono }}
                          />
                        )}
                      </div>
                    </div>
                  </div>
                )}
              </div>

              {/* Selected chapters */}
              <div>
                <div style={{ ...labelStyle, marginBottom: 6 }}>
                  {t('platformPublish.chaptersLabel', 'Chapters')} ({selectedChapters.length})
                </div>
                <div style={{ border: '1px solid var(--border-subtle)', backgroundColor: 'var(--bg-deep)', maxHeight: 170, overflowY: 'auto' }}>
                  {selectedChapters.length === 0 ? (
                    <div style={{ padding: 12, color: 'var(--text-tertiary)', fontSize: 12 }}>
                      {t('platformPublish.noChapters', 'No chapters selected.')}
                    </div>
                  ) : (
                    selectedChapters.map((ch) => {
                      const isUpdate = Boolean(isSameLinkedWork && savedLink.entries?.[String(ch.id)])
                      return (
                        <div
                          key={ch.id}
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: 10,
                            padding: '7px 12px',
                            borderBottom: '1px solid var(--border-subtle)',
                          }}
                        >
                          <span style={{ fontSize: 12, color: 'var(--text-primary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {ch.title || `Chapter ${ch.chapter_number}`}
                          </span>
                          <span
                            style={{
                              fontSize: 9,
                              ...mono,
                              textTransform: 'uppercase',
                              letterSpacing: '0.06em',
                              padding: '2px 6px',
                              flexShrink: 0,
                              border: `1px solid ${isUpdate ? 'var(--accent-amber)' : 'var(--border-subtle)'}`,
                              color: isUpdate ? 'var(--accent-amber)' : 'var(--text-tertiary)',
                            }}
                          >
                            {isUpdate ? t('platformPublish.tagUpdate', 'Update') : t('platformPublish.tagNew', 'New')}
                          </span>
                        </div>
                      )
                    })
                  )}
                </div>
              </div>

              {/* Proof attachment */}
              <div style={{ padding: 12, backgroundColor: 'var(--bg-surface)', border: '1px solid var(--border-subtle)', display: 'flex', flexDirection: 'column', gap: 10 }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', fontSize: 12, color: 'var(--text-primary)' }}>
                  <input
                    type="checkbox"
                    checked={attachProof}
                    onChange={(e) => setAttachProof(e.target.checked)}
                    style={{ accentColor: 'var(--accent-amber)' }}
                  />
                  <span>{t('platformPublish.attachProof', 'Attach Pentimento replay proof')}</span>
                </label>
                {attachProof && (
                  <select
                    value={flptmMode}
                    onChange={(e) => setFlptmMode(e.target.value)}
                    style={{ ...inputStyle, ...mono, fontSize: 12 }}
                  >
                    {PROOF_MODES.map((m) => (
                      <option key={m} value={m}>{proofModeLabels[m]}</option>
                    ))}
                  </select>
                )}
              </div>

              {publishError && (
                <div role="alert" style={{ color: 'var(--accent-red)', fontSize: 11, ...mono }}>
                  {publishError}
                </div>
              )}

              {publishResult && (
                <div
                  role="status"
                  style={{
                    padding: 12,
                    backgroundColor: 'var(--bg-deep)',
                    border: `1px solid ${publishResult.warning ? 'var(--accent-amber)' : 'var(--accent-green)'}`,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 6,
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
                    <span style={{ color: 'var(--accent-green)', fontSize: 12, ...mono }}>
                      {t('platformPublish.publishedCount', 'Published {{count}} chapters', { count: publishResult.count })}
                    </span>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                      {publishResult.workUrl && (
                        <button
                          type="button"
                          onClick={() => window.api.platformOpenUrl?.(publishResult.workUrl)}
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
                          {t('platformPublish.openOnPlatform', 'Open on fleshnote.org')}
                        </button>
                      )}
                      {publishResult.proofUrl && (
                        <button
                          type="button"
                          onClick={() => window.api.platformOpenUrl?.(publishResult.proofUrl)}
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
                          {t('platformPublish.openProof', 'Open proof')}
                        </button>
                      )}
                    </div>
                  </div>
                  {publishResult.warning && (
                    <div style={{ color: 'var(--accent-amber)', fontSize: 11, ...mono }}>
                      {publishResult.warning}
                    </div>
                  )}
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
              disabled={publishing || loadingWorks || selectedChapters.length === 0}
              onClick={handlePublish}
              style={{
                padding: '9px 18px',
                backgroundColor: (publishing || loadingWorks || selectedChapters.length === 0) ? 'var(--bg-elevated)' : 'var(--accent-amber)',
                border: 'none',
                borderRadius: 0,
                color: (publishing || loadingWorks || selectedChapters.length === 0) ? 'var(--text-tertiary)' : 'var(--bg-deep)',
                cursor: (publishing || loadingWorks || selectedChapters.length === 0) ? 'not-allowed' : 'pointer',
                ...mono,
                fontSize: 11,
                fontWeight: 600,
                textTransform: 'uppercase',
                letterSpacing: '0.06em',
              }}
            >
              {publishing
                ? t('platformPublish.publishingBtn', 'Publishing…')
                : t('platformPublish.publishBtn', 'Publish drafts')}
            </button>
          )}
        </div>
      </div>
    </div>
  )
}
