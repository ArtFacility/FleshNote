import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { getPersonalDefaults } from '../utils/personalDefaults'
import { fmtExpiry } from '../utils/reviewProblems'
import { maybeOpenPlatformAction } from '../utils/platformErrors'

const EXPIRY_DAYS = [7, 14, 30, 90, 0] // 0: no expiry, works offline
const ONLINE_EXPIRY_DAYS = [7, 14, 30, 90]

/**
 * Makes a review copy (.flreview) or uploads the project to app.fleshnote.org
 * for online beta reading. Both modes share the same chapter and content
 * visibility scope (entities, secrets, plot twists).
 */
export default function SendForReviewModal({
  isOpen,
  onClose,
  projectPath,
  projectConfig,
  chapters,
  initialMode = 'file',
}) {
  const { t } = useTranslation()
  const [mode, setMode] = useState(initialMode) // 'online' | 'file'
  const [reviewer, setReviewer] = useState('')
  const [message, setMessage] = useState('')
  const [author, setAuthor] = useState('')
  const [pick, setPick] = useState(false)
  const [selected, setSelected] = useState(() => new Set())
  const [scope, setScope] = useState({ entities: true, with_secrets: false, plot: false })
  const [phase, setPhase] = useState('idle') // idle | working | done
  const [error, setError] = useState('')
  const [savedPath, setSavedPath] = useState('')
  const [expiryDays, setExpiryDays] = useState(30)
  const [expiresAt, setExpiresAt] = useState('')
  const [serverDown, setServerDown] = useState(false)

  // Online (app.fleshnote.org) state
  const [platformStatus, setPlatformStatus] = useState(null)
  const [checkingPlatform, setCheckingPlatform] = useState(false)
  const [loggingIn, setLoggingIn] = useState(false)
  const [existingOnline, setExistingOnline] = useState(null)
  const [createLink, setCreateLink] = useState(true)
  const [linkHandle, setLinkHandle] = useState('')
  const [linkLocked, setLinkLocked] = useState(false)
  const [onlineExpiryDays, setOnlineExpiryDays] = useState(30)
  const [onlineResult, setOnlineResult] = useState(null)
  const [copiedLink, setCopiedLink] = useState(false)

  const refreshOnlineStatus = async () => {
    if (!window.api?.platformGetStatus) {
      setPlatformStatus({ logged_in: false, web_unsupported: true })
      return
    }
    setCheckingPlatform(true)
    try {
      const st = await window.api.platformGetStatus()
      setPlatformStatus(st || { logged_in: false })
      if (st?.logged_in && window.api?.platformListReviewProjects) {
        const listed = await window.api.platformListReviewProjects()
        if (listed?.status === 'ok' && Array.isArray(listed.projects)) {
          const match = listed.projects.find(
            (p) => projectConfig?.project_id && p.desktop_id === projectConfig.project_id
          )
          setExistingOnline(match || null)
        } else {
          setExistingOnline(null)
        }
      } else {
        setExistingOnline(null)
      }
    } catch {
      setPlatformStatus({ logged_in: false })
      setExistingOnline(null)
    } finally {
      setCheckingPlatform(false)
    }
  }

  useEffect(() => {
    if (!isOpen) return
    setMode(initialMode === 'online' ? 'online' : 'file')
    setPhase('idle')
    setError('')
    setSavedPath('')
    setExpiresAt('')
    setServerDown(false)
    setOnlineResult(null)
    setCopiedLink(false)
    setSelected(new Set((chapters || []).map((c) => c.id)))
    getPersonalDefaults().then((d) => setAuthor(projectConfig?.author_name || d.author_name || '')).catch(() => { })
    refreshOnlineStatus()
  }, [isOpen, initialMode])

  if (!isOpen) return null
  const title = projectConfig?.project_name || t('review.untitled', 'Untitled')
  const chosen = pick ? (chapters || []).filter((c) => selected.has(c.id)) : (chapters || [])
  const words = chosen.reduce((sum, c) => sum + (c.word_count || 0), 0)

  const createFile = async (days = expiryDays) => {
    setPhase('working')
    setError('')
    setServerDown(false)
    try {
      const name = reviewer.trim()
      const res = await window.api.exportReviewPackage({
        project_path: projectPath,
        defaultName: name ? `${title} - for ${name}` : `${title} - review copy`,
        reviewer_label: name,
        author_label: author.trim(),
        message: message.trim(),
        expires_days: days,
        scope: {
          entities: scope.entities,
          with_secrets: scope.entities && scope.with_secrets,
          plot: scope.plot,
          chapter_ids: pick ? chosen.map((c) => c.id) : null,
        },
      })
      if (res?.status === 'ok') {
        setSavedPath(res.path)
        setExpiresAt(res.expires_at || '')
        setPhase('done')
      } else if (res?.error === 'key_server_unreachable' || res?.error === 'untrusted_server') {
        setServerDown(true)
        setPhase('idle')
      } else {
        if (res?.status !== 'cancelled') setError(res?.message || t('sendReview.failed', 'The review copy could not be saved.'))
        setPhase('idle')
      }
    } catch (err) {
      setError(err?.message || t('sendReview.failed', 'The review copy could not be saved.'))
      setPhase('idle')
    }
  }

  const sendOnline = async () => {
    setPhase('working')
    setError('')
    setCopiedLink(false)
    try {
      const handleClean = linkHandle.trim().replace(/^@+/, '')
      const chapterIds = pick ? chosen.map((c) => String(c.id)) : null
      const res = await window.api.platformSendReview({
        project_path: projectPath,
        filename: `${title}.flnote`,
        scope: {
          entities: scope.entities,
          with_secrets: scope.entities && scope.with_secrets,
          plot: scope.plot,
          chapter_ids: chapterIds,
        },
        create_link: createLink,
        link_options: createLink
          ? {
              expiry_days: onlineExpiryDays,
              reviewer_label: reviewer.trim() || undefined,
              reviewer_handle: handleClean || undefined,
              locked: Boolean(handleClean && linkLocked),
              ...(chapterIds ? { chapter_ids: chapterIds } : {}),
            }
          : undefined,
      })
      if (res?.status === 'ok') {
        setOnlineResult(res)
        setPhase('done')
      } else {
        maybeOpenPlatformAction(res, platformStatus?.base_url)
        setError(res?.message || t('sendReview.onlineFailed', 'Could not upload the project for online review.'))
        setPhase('idle')
      }
    } catch (err) {
      setError(err?.message || t('sendReview.onlineFailed', 'Could not upload the project for online review.'))
      setPhase('idle')
    }
  }

  const handlePlatformLogin = async () => {
    if (!window.api?.platformLogin) return
    setLoggingIn(true)
    setError('')
    try {
      const res = await window.api.platformLogin()
      if (res?.status === 'ok') {
        await refreshOnlineStatus()
      } else if (res?.status !== 'cancelled') {
        setError(res?.message || t('sendReview.loginFailed', 'Sign in did not finish.'))
      }
    } catch (err) {
      setError(err?.message || t('sendReview.loginFailed', 'Sign in did not finish.'))
    } finally {
      setLoggingIn(false)
    }
  }

  const handleExportFlnoteFallback = async () => {
    setError('')
    const res = await window.api.exportFlnote({
      project_path: projectPath,
      defaultName: title,
    })
    if (res?.status === 'ok') {
      setSavedPath(res.path)
      setOnlineResult(null)
      setMode('file')
      setPhase('done')
    } else if (res?.status === 'error') {
      setError(res.message || t('exportChooser.failed', 'The export failed.'))
    }
  }

  const copyLink = async (url) => {
    try {
      await navigator.clipboard.writeText(url)
      setCopiedLink(true)
    } catch {
      /* ignore */
    }
  }

  const toggleChapter = (id) => setSelected((prev) => {
    const next = new Set(prev)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    return next
  })

  const isOnline = mode === 'online'
  const canSubmitOnline = isOnline && platformStatus?.logged_in && !platformStatus?.web_unsupported && chosen.length > 0 && phase !== 'working'

  return (
    <div className="settings-modal-overlay" onClick={onClose}>
      <div className="settings-modal send-review" onClick={(e) => e.stopPropagation()}>
        <div className="send-review-head">
          <h2>{t('sendReview.title', 'Send for review')}</h2>
          <button type="button" className="send-review-close" onClick={onClose} aria-label={t('sendReview.close', 'Close')}>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <line x1="18" y1="6" x2="6" y2="18" /><line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
        </div>

        {phase === 'done' && onlineResult ? (
          <div className="send-review-body">
            <div className="send-review-done">
              {t('sendReview.onlineDoneTitle', 'Uploaded for review (v{{version}})', { version: onlineResult.version || 1 })}
            </div>
            {onlineResult.link_url && (
              <div className="send-review-link-box">
                <div className="send-review-path">{onlineResult.link_url}</div>
                <div className="send-review-actions" style={{ justifyContent: 'flex-start' }}>
                  <button type="button" className="import-btn secondary" onClick={() => copyLink(onlineResult.link_url)}>
                    {copiedLink ? t('sendReview.copied', 'Copied') : t('sendReview.copyLink', 'Copy review link')}
                  </button>
                </div>
              </div>
            )}
            {onlineResult.link_warning && (
              <div className="send-review-error">{onlineResult.link_warning}</div>
            )}
            <ol className="send-review-steps">
              <li>{t('sendReview.onlineStep1', 'Manage reviewer links, chapter access, or @handle invites on app.fleshnote.org.')}</li>
              <li>{t('sendReview.onlineStep2', 'When reviewers publish their notes, bring them straight into the IDE with Options → Pull online reviews (or from the Reviews panel).')}</li>
            </ol>
            <div className="send-review-actions">
              <button type="button" className="import-btn secondary" onClick={() => window.api.platformOpenUrl?.(onlineResult.dashboard_url)}>
                {t('sendReview.openPlatform', 'Open on app.fleshnote.org')}
              </button>
              <button type="button" className="import-btn primary" onClick={onClose}>
                {t('sendReview.done', 'Done')}
              </button>
            </div>
          </div>
        ) : phase === 'done' ? (
          <div className="send-review-body">
            <div className="send-review-done">{t('sendReview.doneTitle', 'Review copy saved')}</div>
            <div className="send-review-path">{savedPath}</div>
            {expiresAt && (
              <div className="send-review-expiry">
                {t('sendReview.doneExpiry', 'This copy stops opening on {{date}}. You can withdraw it sooner from the Reviews panel.', { date: fmtExpiry(expiresAt) })}
              </div>
            )}
            <ol className="send-review-steps">
              <li>{t('sendReview.step1', 'Send this file to your reviewer however you like: email, chat, a USB stick.')}</li>
              <li>{t('sendReview.step2', 'They open it with FleshNote (free). Double-clicking the file is enough once FleshNote is installed.')}</li>
              <li>{t('sendReview.step3', 'When they are done, FleshNote saves a copy for them to send back to you.')}</li>
              <li>{t('sendReview.step4', 'Bring it in with Options → Import reviews, or by double-clicking it. Their notes appear in the Reviews panel beside your text.')}</li>
            </ol>
            <div className="send-review-actions">
              <button type="button" className="import-btn secondary" onClick={() => window.api.showItemInFolder(savedPath)}>
                {t('sendReview.showInFolder', 'Show in folder')}
              </button>
              <button type="button" className="import-btn primary" onClick={onClose}>
                {t('sendReview.done', 'Done')}
              </button>
            </div>
          </div>
        ) : (
          <div className="send-review-body">
            <div className="send-review-field">
              <span>{t('sendReview.modeLabel', 'How do you want to share it?')}</span>
              <div className="send-review-seg">
                <button type="button" className={isOnline ? 'on' : ''} onClick={() => { setMode('online'); setError(''); setServerDown(false) }}>
                  {t('sendReview.modeOnline', 'Online (app.fleshnote.org)')}
                </button>
                <button type="button" className={!isOnline ? 'on' : ''} onClick={() => { setMode('file'); setError('') }}>
                  {t('sendReview.modeFile', 'Local file (.flreview)')}
                </button>
              </div>
              <span className="send-review-hint">
                {isOnline
                  ? t('sendReview.modeOnlineHint', 'Reviewers read and comment in the browser with no install. You can create multiple links and pull feedback back into the IDE.')
                  : t('sendReview.modeFileHint', 'A single encrypted or plain file for a beta reader using FleshNote IDE. Works offline and supports self-destruct timers.')}
              </span>
            </div>

            {isOnline && (
              <div className="send-review-online-card">
                {checkingPlatform ? (
                  <span className="send-review-hint">{t('sendReview.checkingAccount', 'Checking app.fleshnote.org session…')}</span>
                ) : platformStatus?.web_unsupported ? (
                  <>
                    <div className="send-review-hint">{t('sendReview.onlineDesktopOnly', 'Direct upload requires the desktop app. Export a .flnote file and upload it at app.fleshnote.org, or use Local file (.flreview).')}</div>
                    <button type="button" className="import-btn secondary" onClick={handleExportFlnoteFallback}>
                      {t('sendReview.exportFlnoteManual', 'Export .flnote file…')}
                    </button>
                  </>
                ) : !platformStatus?.logged_in ? (
                  <>
                    <div className="send-review-hint">{t('sendReview.signInPrompt', 'Sign in to app.fleshnote.org to upload this book directly and manage reviewer links.')}</div>
                    <div className="send-review-actions" style={{ justifyContent: 'flex-start' }}>
                      <button type="button" className="import-btn primary" disabled={loggingIn} onClick={handlePlatformLogin}>
                        {loggingIn ? t('sendReview.signingIn', 'Waiting for browser…') : t('sendReview.signIn', 'Log in to app.fleshnote.org')}
                      </button>
                      <button type="button" className="import-btn secondary" onClick={handleExportFlnoteFallback}>
                        {t('sendReview.exportFlnoteManual', 'Export .flnote manually')}
                      </button>
                    </div>
                  </>
                ) : (
                  <div className="send-review-account-row">
                    <span>
                      {t('sendReview.signedInAs', 'Signed in as @{{handle}}', {
                        handle: platformStatus.user?.handle || platformStatus.user?.username || 'writer',
                      })}
                    </span>
                    {existingOnline && (
                      <span className="send-review-hint">
                        {t('sendReview.existingVersion', 'Already uploaded as v{{current}} — sending creates v{{next}} and keeps existing links.', {
                          current: existingOnline.version || 1,
                          next: (existingOnline.version || 1) + 1,
                        })}
                      </span>
                    )}
                  </div>
                )}
              </div>
            )}

            <label className="send-review-field">
              <span>{t('sendReview.reviewer', 'Who is it for? (optional)')}</span>
              <input value={reviewer} onChange={(e) => setReviewer(e.target.value)} maxLength={120}
                placeholder={t('sendReview.reviewerPlaceholder', 'e.g. Anna')} />
              {!isOnline && (
                <span className="send-review-hint">
                  {t('sendReview.sharedFileHint', 'Leave blank if sending the same file to multiple readers — each can enter their own name.')}
                </span>
              )}
            </label>

            {!isOnline && (
              <>
                <label className="send-review-field">
                  <span>{t('sendReview.message', 'A note for them (optional)')}</span>
                  <textarea rows={3} value={message} onChange={(e) => setMessage(e.target.value)} maxLength={2000}
                    placeholder={t('sendReview.messagePlaceholder', 'What would you like feedback on?')} />
                </label>
                <label className="send-review-field">
                  <span>{t('sendReview.author', 'Your name, as they will see it')}</span>
                  <input value={author} onChange={(e) => setAuthor(e.target.value)} maxLength={120} />
                </label>
              </>
            )}

            <div className="send-review-field">
              <span>{t('sendReview.chapters', 'Chapters')}</span>
              <div className="send-review-seg">
                <button type="button" className={!pick ? 'on' : ''} onClick={() => setPick(false)}>
                  {t('sendReview.allChapters', 'All ({{n}})', { n: (chapters || []).length })}
                </button>
                <button type="button" className={pick ? 'on' : ''} onClick={() => setPick(true)}>
                  {t('sendReview.someChapters', 'Choose')}
                </button>
              </div>
              {pick && (
                <div className="send-review-chapters">
                  {(chapters || []).map((c) => (
                    <label key={c.id}>
                      <input type="checkbox" checked={selected.has(c.id)} onChange={() => toggleChapter(c.id)} />
                      <span>{c.chapter_number}. {c.title}</span>
                    </label>
                  ))}
                </div>
              )}
              <span className="send-review-hint">
                {t('sendReview.summary', '{{chapters}} chapters · {{words}} words', { chapters: chosen.length, words: words.toLocaleString() })}
              </span>
            </div>

            <div className="send-review-field">
              <span>{t('sendReview.canSee', 'They can also see')}</span>
              <label className="send-review-check">
                <input type="checkbox" checked={scope.entities}
                  onChange={(e) => setScope((s) => ({ ...s, entities: e.target.checked, with_secrets: e.target.checked && s.with_secrets }))} />
                <span>{t('sendReview.entities', 'Characters, places and lore: names and public details')}</span>
              </label>
              <label className={`send-review-check ${scope.entities ? '' : 'is-off'}`}>
                <input type="checkbox" disabled={!scope.entities} checked={scope.with_secrets}
                  onChange={(e) => setScope((s) => ({ ...s, with_secrets: e.target.checked }))} />
                <span>{t('sendReview.secrets', 'Author-only details too (bios, true goals)')}</span>
              </label>
              <label className="send-review-check">
                <input type="checkbox" checked={scope.plot} onChange={(e) => setScope((s) => ({ ...s, plot: e.target.checked }))} />
                <span>{t('sendReview.plot', 'Plot twists and foreshadowing (spoilers)')}</span>
              </label>
            </div>

            {isOnline ? (
              platformStatus?.logged_in && (
                <div className="send-review-field">
                  <label className="send-review-check">
                    <input type="checkbox" checked={createLink} onChange={(e) => setCreateLink(e.target.checked)} />
                    <span>{t('sendReview.createLinkNow', 'Create a reviewer link right away')}</span>
                  </label>
                  {createLink && (
                    <div className="send-review-online-link-opts">
                      <label className="send-review-field">
                        <span>{t('sendReview.reviewerHandle', 'Deliver to @handle (optional)')}</span>
                        <input value={linkHandle} onChange={(e) => setLinkHandle(e.target.value)} maxLength={64}
                          placeholder={t('sendReview.reviewerHandlePlaceholder', '@username')} />
                      </label>
                      <label className={`send-review-check ${linkHandle.trim() ? '' : 'is-off'}`}>
                        <input type="checkbox" disabled={!linkHandle.trim()} checked={Boolean(linkHandle.trim() && linkLocked)}
                          onChange={(e) => setLinkLocked(e.target.checked)} />
                        <span>{t('sendReview.lockToHandle', 'Require this account to sign in to open')}</span>
                      </label>
                      <div className="send-review-field">
                        <span>{t('sendReview.linkExpiry', 'Link expires after')}</span>
                        <div className="send-review-seg">
                          {ONLINE_EXPIRY_DAYS.map((d) => (
                            <button key={d} type="button" className={onlineExpiryDays === d ? 'on' : ''} onClick={() => setOnlineExpiryDays(d)}>
                              {t('sendReview.days', '{{n}} days', { n: d })}
                            </button>
                          ))}
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              )
            ) : (
              <div className="send-review-field">
                <span>{t('sendReview.expiry', 'Stops opening after')}</span>
                <div className="send-review-seg">
                  {EXPIRY_DAYS.map((d) => (
                    <button key={d} type="button" className={expiryDays === d ? 'on' : ''} onClick={() => setExpiryDays(d)}>
                      {d ? t('sendReview.days', '{{n}} days', { n: d }) : t('sendReview.noExpiry', 'Never')}
                    </button>
                  ))}
                </div>
                <span className="send-review-hint">
                  {expiryDays
                    ? t('sendReview.expiryHint', 'After that the file is dead weight, wherever it ended up. Needs an internet connection to make, and for them to open it the first time.')
                    : t('sendReview.noExpiryHint', 'The file stays readable forever and works fully offline.')}
                </span>
              </div>
            )}

            {serverDown && !isOnline && (
              <div className="send-review-error">
                {t('sendReview.serverDown', 'The FleshNote key server could not be reached, so the copy could not be locked.')}
                {' '}
                <button type="button" className="reviews-text-btn accent" onClick={() => { setExpiryDays(0); createFile(0) }}>
                  {t('sendReview.saveUnlocked', 'Save without expiry instead')}
                </button>
              </div>
            )}
            {error && <div className="send-review-error">{error}</div>}
            <div className="send-review-actions">
              <button type="button" className="import-btn secondary" onClick={onClose}>
                {t('sendReview.cancel', 'Cancel')}
              </button>
              {isOnline ? (
                <button type="button" className="import-btn primary" disabled={!canSubmitOnline} onClick={sendOnline}>
                  {phase === 'working'
                    ? t('sendReview.uploading', 'Uploading…')
                    : t('sendReview.uploadOnline', 'Upload for review')}
                </button>
              ) : (
                <button type="button" className="import-btn primary" disabled={phase === 'working' || chosen.length === 0} onClick={() => createFile()}>
                  {phase === 'working'
                    ? (expiryDays ? t('sendReview.locking', 'Locking the copy…') : t('sendReview.working', 'Saving…'))
                    : t('sendReview.create', 'Save review copy')}
                </button>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
