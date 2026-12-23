import { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { editorHtmlToFolioBody } from '../utils/folioBody'
import { matchChaptersToRemote, parsePlatformLink } from '../utils/platformSync'
import { maybeOpenPlatformAction } from '../utils/platformErrors'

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

  const [remoteLoading, setRemoteLoading] = useState(false)
  const [remoteEntries, setRemoteEntries] = useState([])
  const [actions, setActions] = useState({})
  const remoteReqRef = useRef(0)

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
        maybeOpenPlatformAction(res, status?.base_url)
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
        const rawLink = freshCfg?.config?.platform_link ?? freshCfg?.platform_link ?? projectConfig?.platform_link
        currentLink = parsePlatformLink(rawLink)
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

  useEffect(() => {
    if (!isOpen || !status?.logged_in || workMode !== 'existing' || !selectedWorkId) {
      setRemoteEntries([])
      setRemoteLoading(false)
      return
    }
    let alive = true
    const reqId = ++remoteReqRef.current
    if (!window.api.platformGetWork) {
      setRemoteEntries([])
      setRemoteLoading(false)
      return
    }
    setRemoteLoading(true)
    ;(async () => {
      try {
        const res = await window.api.platformGetWork(selectedWorkId)
        if (!alive || reqId !== remoteReqRef.current) return
        if (res?.status === 'ok') {
          setRemoteEntries(Array.isArray(res.work?.entries) ? res.work.entries : [])
        } else {
          setRemoteEntries([])
        }
      } catch {
        if (alive && reqId === remoteReqRef.current) setRemoteEntries([])
      } finally {
        if (alive && reqId === remoteReqRef.current) setRemoteLoading(false)
      }
    })()
    return () => { alive = false }
  }, [isOpen, status?.logged_in, workMode, selectedWorkId])

  const matches = useMemo(() => {
    if (workMode !== 'existing') {
      return (selectedChapters || []).map((ch) => ({
        ch,
        status: 'new',
        remoteEntry: null,
        defaultAction: 'create',
      }))
    }
    return matchChaptersToRemote(selectedChapters, remoteEntries, savedLink, selectedWorkId)
  }, [workMode, selectedChapters, remoteEntries, savedLink, selectedWorkId])

  useEffect(() => {
    const nextActions = {}
    for (const m of matches) {
      nextActions[String(m.ch.id)] = m.defaultAction
    }
    setActions(nextActions)
  }, [matches])

  const activeMatches = useMemo(
    () => matches.filter((m) => (actions[String(m.ch.id)] ?? m.defaultAction) !== 'skip'),
    [matches, actions]
  )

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

  const handlePublish = async () => {
    if (publishing || loadingWorks || remoteLoading || activeMatches.length === 0) return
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
          maybeOpenPlatformAction(created, status?.base_url)
          setPublishError(created?.message || t('platformPublish.createWorkFailed', 'Could not create project.'))
          return
        }
        targetWorkId = String(created.work.id)
        setWorks((prev) => [created.work, ...prev])
        setWorkMode('existing')
        setSelectedWorkId(targetWorkId)
      }

      const entriesPayload = []
      const titleByLocalId = new Map()

      for (const m of activeMatches) {
        const ch = m.ch
        const action = actions[String(ch.id)] ?? m.defaultAction
        const loaded = await window.api.loadChapterContent?.(projectPath, ch.id)
        const body = editorHtmlToFolioBody(loaded?.content || '')
        const chTitle = ch.title || `Chapter ${ch.chapter_number}`
        titleByLocalId.set(String(ch.id), chTitle)
        entriesPayload.push({
          local_id: ch.id,
          entry_id: action === 'update' && m.remoteEntry?.id ? m.remoteEntry.id : null,
          title: chTitle,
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
        maybeOpenPlatformAction(pubRes, status?.base_url)
        setPublishError(pubRes?.message || t('platformPublish.publishFailed', 'Publish failed.'))
        return
      }

      const finalWorkId = String(pubRes.work_id || targetWorkId)
      const mergedEntries =
        savedLink.work_id && String(savedLink.work_id) === finalWorkId ? { ...savedLink.entries } : {}
      const nowIso = new Date().toISOString()
      for (const item of pubRes.entries || []) {
        if (item?.local_id != null && item?.entry_id) {
          const localKey = String(item.local_id)
          mergedEntries[localKey] = {
            entry_id: String(item.entry_id),
            synced_at: item.updated_at || nowIso,
            title: titleByLocalId.get(localKey) || '',
          }
        }
      }
      const nextLink = { work_id: finalWorkId, entries: mergedEntries }
      await window.api.updateProjectConfig?.(projectPath, 'platform_link', JSON.stringify(nextLink), 'json')
      setSavedLink(nextLink)

      if (window.api.platformGetWork) {
        const reqId = ++remoteReqRef.current
        try {
          const refreshed = await window.api.platformGetWork(finalWorkId)
          if (reqId === remoteReqRef.current && refreshed?.status === 'ok') {
            setRemoteEntries(Array.isArray(refreshed.work?.entries) ? refreshed.work.entries : [])
          }
        } catch {
          /* ignore refresh failure */
        } finally {
          if (reqId === remoteReqRef.current) setRemoteLoading(false)
        }
      }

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

  const hasConflictOverwrite = matches.some(
    (m) => m.status === 'conflict' && (actions[String(m.ch.id)] ?? m.defaultAction) === 'update'
  )
  const hasSkippedMatch = matches.some(
    (m) =>
      (m.status === 'conflict' || m.status === 'title_match') &&
      (actions[String(m.ch.id)] ?? m.defaultAction) === 'skip'
  )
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
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
                  <span style={{ ...labelStyle, marginBottom: 0 }}>
                    {t('platformPublish.chaptersLabel', 'Chapters')} ({activeMatches.length}/{selectedChapters.length})
                  </span>
                  {remoteLoading && (
                    <span style={{ color: 'var(--text-tertiary)', fontSize: 10, ...mono }}>
                      {t('platformPublish.loadingChapters', 'Checking remote chapters…')}
                    </span>
                  )}
                </div>

                {hasConflictOverwrite && (
                  <div
                    role="alert"
                    style={{
                      marginBottom: 8,
                      padding: '8px 10px',
                      border: '1px solid var(--accent-amber)',
                      backgroundColor: 'var(--accent-amber-dim)',
                      color: 'var(--accent-amber)',
                      fontSize: 11,
                      ...mono,
                    }}
                  >
                    {t('platformPublish.conflictOverwriteWarning', 'Overwriting chapters edited on fleshnote.org.')}
                  </div>
                )}
                {!hasConflictOverwrite && hasSkippedMatch && (
                  <div
                    style={{
                      marginBottom: 8,
                      padding: '8px 10px',
                      border: '1px solid var(--border-subtle)',
                      backgroundColor: 'var(--bg-surface)',
                      color: 'var(--text-secondary)',
                      fontSize: 11,
                      ...mono,
                    }}
                  >
                    {t('platformPublish.skippedMatchInfo', 'Matched chapters are skipped unless set to Overwrite.')}
                  </div>
                )}

                <div style={{ border: '1px solid var(--border-subtle)', backgroundColor: 'var(--bg-deep)', maxHeight: 200, overflowY: 'auto' }}>
                  {selectedChapters.length === 0 ? (
                    <div style={{ padding: 12, color: 'var(--text-tertiary)', fontSize: 12 }}>
                      {t('platformPublish.noChapters', 'No chapters selected.')}
                    </div>
                  ) : (
                    matches.map((m) => {
                      const ch = m.ch
                      const action = actions[String(ch.id)] ?? m.defaultAction
                      const words = m.remoteEntry?.words || 0

                      let pillText = t('platformPublish.statusNew', 'New')
                      let pillBorder = 'var(--border-subtle)'
                      let pillColor = 'var(--text-tertiary)'

                      if (m.status === 'linked') {
                        pillText = words > 0
                          ? t('platformPublish.statusLinkedWords', 'Linked · {{words}}w', { words })
                          : t('platformPublish.statusLinked', 'Linked')
                        pillBorder = 'var(--accent-green)'
                        pillColor = 'var(--accent-green)'
                      } else if (m.status === 'title_match') {
                        pillText = words > 0
                          ? t('platformPublish.statusTitleMatchWords', 'Exists on web · {{words}}w', { words })
                          : t('platformPublish.statusTitleMatch', 'Exists on web')
                        pillBorder = 'var(--border-subtle)'
                        pillColor = 'var(--text-secondary)'
                      } else if (m.status === 'conflict') {
                        pillText = t('platformPublish.statusConflictWords', 'Edited on web · {{words}}w', { words })
                        pillBorder = 'var(--accent-amber)'
                        pillColor = 'var(--accent-amber)'
                      }

                      return (
                        <div
                          key={ch.id}
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: 8,
                            padding: '7px 10px',
                            borderBottom: '1px solid var(--border-subtle)',
                            opacity: action === 'skip' ? 0.65 : 1,
                          }}
                        >
                          <span
                            style={{
                              flex: 1,
                              minWidth: 0,
                              fontSize: 12,
                              color: 'var(--text-primary)',
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              whiteSpace: 'nowrap',
                            }}
                          >
                            {ch.title || `Chapter ${ch.chapter_number}`}
                          </span>
                          <span
                            style={{
                              fontSize: 9,
                              ...mono,
                              textTransform: 'uppercase',
                              letterSpacing: '0.05em',
                              padding: '2px 6px',
                              flexShrink: 0,
                              border: `1px solid ${pillBorder}`,
                              color: pillColor,
                            }}
                          >
                            {pillText}
                          </span>
                          <select
                            aria-label={ch.title || `Chapter ${ch.chapter_number}`}
                            value={action}
                            onChange={(e) => {
                              const val = e.target.value
                              setActions((prev) => ({ ...prev, [String(ch.id)]: val }))
                            }}
                            style={{
                              padding: '3px 6px',
                              backgroundColor: 'var(--bg-elevated)',
                              border: '1px solid var(--border-subtle)',
                              borderRadius: 0,
                              color: 'var(--text-primary)',
                              ...mono,
                              fontSize: 10,
                              flexShrink: 0,
                              outline: 'none',
                            }}
                          >
                            {m.remoteEntry ? (
                              <>
                                <option value="update">
                                  {m.status === 'conflict' || m.status === 'title_match'
                                    ? t('platformPublish.actionOverwrite', 'Overwrite existing')
                                    : t('platformPublish.actionUpdate', 'Update existing')}
                                </option>
                                <option value="create">
                                  {t('platformPublish.actionCreateNew', 'Upload as new')}
                                </option>
                                <option value="skip">
                                  {t('platformPublish.actionSkip', 'Skip')}
                                </option>
                              </>
                            ) : (
                              <>
                                <option value="create">
                                  {t('platformPublish.actionNewDraft', 'New draft')}
                                </option>
                                <option value="skip">
                                  {t('platformPublish.actionSkip', 'Skip')}
                                </option>
                              </>
                            )}
                          </select>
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
              disabled={publishing || loadingWorks || remoteLoading || activeMatches.length === 0}
              onClick={handlePublish}
              style={{
                padding: '9px 18px',
                backgroundColor: (publishing || loadingWorks || remoteLoading || activeMatches.length === 0) ? 'var(--bg-elevated)' : 'var(--accent-amber)',
                border: 'none',
                borderRadius: 0,
                color: (publishing || loadingWorks || remoteLoading || activeMatches.length === 0) ? 'var(--text-tertiary)' : 'var(--bg-deep)',
                cursor: (publishing || loadingWorks || remoteLoading || activeMatches.length === 0) ? 'not-allowed' : 'pointer',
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
