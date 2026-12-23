import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  verificationOn, setVerificationDefault, externalTsaOn, setExternalTsa,
  getTsaUrl, setTsaUrl, applyToProject, DEFAULT_TSA_URL
} from '../utils/pentimentoVerification'
import { getPersonalDefaults, setPersonalDefaults } from '../utils/personalDefaults'
import { maybeOpenPlatformAction } from '../utils/platformErrors'

const DYSLEXIA_KEY = 'fn_dyslexia_mode'

const UI_LANGUAGES = [
  { code: 'en', label: 'English' },
  { code: 'hu', label: 'Magyar' },
  { code: 'pl', label: 'Polski' },
  { code: 'ar', label: 'العربية' },
]

function readDyslexia() {
  try { return localStorage.getItem(DYSLEXIA_KEY) === 'true' } catch { return false }
}

function writeDyslexia(on) {
  try { localStorage.setItem(DYSLEXIA_KEY, on ? 'true' : 'false') } catch { /* noop */ }
  if (on) document.body.classList.add('dyslexia-mode')
  else document.body.classList.remove('dyslexia-mode')
  // App.jsx re-reads and re-applies (keeps the legacy per-project fallback honest)
  window.dispatchEvent(new Event('fn:appsettings-changed'))
}

export default function PickerSettingsModal({ projects = [], onClose }) {
  const { t } = useTranslation()
  const [tab, setTab] = useState('general')
  const [verified, setVerified] = useState(verificationOn())
  const [external, setExternal] = useState(externalTsaOn())
  const [tsaUrl, setTsaUrlState] = useState(getTsaUrl())
  const [dyslexia, setDyslexia] = useState(readDyslexia())
  const [saved, setSaved] = useState(false)
  const [personal, setPersonal] = useState({ author_name: '', reviewer_name: '', story_language: '' })
  const [nightly, setNightly] = useState(false)
  const [doubleEnter, setDoubleEnter] = useState(false)
  const [platformStatus, setPlatformStatus] = useState(null)
  const [authBusy, setAuthBusy] = useState('idle') // 'idle' | 'waiting' | 'logout'
  const [authError, setAuthError] = useState('')

  useEffect(() => {
    let alive = true
    getPersonalDefaults().then((d) => { if (alive) setPersonal(d) }).catch(() => { })
    window.api.getGlobalConfig?.().then((config) => {
      if (!alive) return
      setNightly(!!config?.nightly_updates)
      setDoubleEnter(!!config?.double_enter_paragraph)
    }).catch(() => { })
    window.api.platformGetStatus?.().then((st) => {
      if (alive && st) setPlatformStatus(st)
    }).catch(() => { })
    return () => { alive = false }
  }, [])

  const refreshPlatformStatus = async () => {
    try {
      const st = await window.api.platformGetStatus?.()
      if (st) setPlatformStatus(st)
      return st
    } catch {
      return null
    }
  }

  const handlePlatformLogin = async () => {
    if (authBusy !== 'idle') return
    setAuthBusy('waiting')
    setAuthError('')
    try {
      const res = await window.api.platformLogin?.()
      if (res?.status === 'ok') {
        const refreshed = await refreshPlatformStatus()
        if (!refreshed) {
          setPlatformStatus({
            logged_in: true,
            user: res.user,
            storage: res.storage,
            base_url: res.base_url,
          })
        }
      } else if (res?.status && res.status !== 'cancelled') {
        maybeOpenPlatformAction(res, platformStatus?.base_url)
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

  const handlePlatformCancel = async () => {
    try {
      await window.api.platformCancelLogin?.()
    } catch { /* noop */ }
    setAuthBusy('idle')
  }

  const handlePlatformLogout = async () => {
    if (authBusy !== 'idle') return
    setAuthBusy('logout')
    setAuthError('')
    try {
      await window.api.platformLogout?.()
      const refreshed = await refreshPlatformStatus()
      if (!refreshed) {
        setPlatformStatus((prev) => ({ ...(prev || {}), logged_in: false, user: undefined }))
      }
    } catch (e) {
      setAuthError(e?.message || t('picker.accountLogoutFailed', 'Sign-out failed.'))
    } finally {
      setAuthBusy('idle')
    }
  }

  const handleOpenDashboard = () => {
    const base = (platformStatus?.base_url || 'https://app.fleshnote.org').replace(/\/+$/, '')
    window.api.platformOpenUrl?.(`${base}/dashboard`)
  }

  const updatePersonal = (key, value) => {
    setPersonal((prev) => ({ ...prev, [key]: value }))
    setPersonalDefaults({ [key]: value })
  }

  // Toggle applies immediately to every project found in the workspace
  useEffect(() => {
    if (!saved) return
    let cancelled = false
    ;(async () => {
      for (const p of projects) {
        if (cancelled) return
        if (!p?.path || p.needs_migration) continue
        await applyToProject(p.path)
      }
    })()
    return () => { cancelled = true }
  }, [verified, external, tsaUrl, saved, projects])

  const toggleVerified = () => {
    const next = !verified
    setVerified(next)
    setVerificationDefault(next)
    setSaved(true)
  }

  const toggleExternal = () => {
    const next = !external
    setExternal(next)
    setExternalTsa(next)
    setSaved(true)
  }

  const toggleDoubleEnter = () => {
    const next = !doubleEnter
    setDoubleEnter(next)
    window.api.updateGlobalConfig({ double_enter_paragraph: next })
  }

  const toggleNightly = async () => {
    const next = !nightly
    setNightly(next)
    await window.api.updateGlobalConfig({ nightly_updates: next })
    window.api.checkForUpdates?.()
  }

  const commitUrl = (value) => {
    setTsaUrl(value)
    setTsaUrlState(getTsaUrl())
    setSaved(true)
  }

  return (
    <div className="popup-overlay" onClick={onClose} style={{ zIndex: 9999 }}>
      <div className="popup-panel" onClick={(e) => e.stopPropagation()} style={{ position: 'relative', width: 520, maxHeight: '80vh', display: 'flex', flexDirection: 'column' }}>
        <div className="popup-header" style={{ marginBottom: 12 }}>
          <span style={{ color: 'var(--accent-amber)' }}>{t('picker.settingsTitle', 'Settings')}</span>
          <button className="popup-close" onClick={onClose}>&times;</button>
        </div>

        <div style={{ display: 'flex', gap: 16, paddingInline: '20px', borderBottom: '1px solid var(--border-subtle)', marginBottom: 16 }}>
          {['general', 'personal'].map((key) => (
            <button
              key={key}
              type="button"
              onClick={() => setTab(key)}
              style={{
                background: 'none', border: 'none', cursor: 'pointer', padding: '0 2px 8px',
                fontFamily: 'var(--font-mono)', fontSize: '11px', textTransform: 'uppercase', letterSpacing: '1px',
                color: tab === key ? 'var(--accent-amber)' : 'var(--text-tertiary)',
                borderBottom: `2px solid ${tab === key ? 'var(--accent-amber)' : 'transparent'}`,
              }}
            >
              {t(key === 'general' ? 'picker.generalTab' : 'picker.personalTab', key === 'general' ? 'General' : 'Personal details')}
            </button>
          ))}
        </div>

        {tab === 'personal' ? (
          <div style={{ overflowY: 'auto', paddingInline: '20px', paddingBottom: '20px', display: 'flex', flexDirection: 'column', gap: 16 }}>
            <p style={{ color: 'var(--text-tertiary)', fontSize: '12px', lineHeight: 1.6, margin: 0 }}>
              {t('picker.personalDesc', 'Used to pre-fill new projects and review packages on this device.')}
            </p>
            <TextField
              label={t('picker.personalAuthor', 'Default author name')}
              desc={t('picker.personalAuthorDesc', 'Pre-filled in the author field when you create a project.')}
              value={personal.author_name}
              placeholder={t('q.authorPlaceholder', 'Anonymous')}
              onChange={(v) => updatePersonal('author_name', v)}
            />
            <TextField
              label={t('picker.personalReviewer', 'Default reviewer name')}
              desc={t('picker.personalReviewerDesc', 'Pre-filled when you open a review package that has no name yet.')}
              value={personal.reviewer_name}
              placeholder={t('review.yourName', 'Your name')}
              onChange={(v) => updatePersonal('reviewer_name', v)}
            />
            <div>
              <label style={{ color: 'var(--text-tertiary)', fontSize: '11px', fontFamily: 'var(--font-mono)', textTransform: 'uppercase', letterSpacing: '0.08em', display: 'block', marginBottom: 6 }}>
                {t('picker.personalLang', 'Default writing language')}
              </label>
              <select
                value={personal.story_language}
                onChange={(e) => updatePersonal('story_language', e.target.value)}
                style={{
                  width: '100%', padding: '8px 10px', backgroundColor: 'var(--bg-elevated)',
                  border: '1px solid var(--border-subtle)', color: 'var(--text-primary)',
                  fontFamily: 'var(--font-sans)', fontSize: '13px', boxSizing: 'border-box',
                }}
              >
                <option value="">{t('picker.personalLangNone', 'No default')}</option>
                {UI_LANGUAGES.map((l) => (
                  <option key={l.code} value={l.code}>{l.label}</option>
                ))}
              </select>
              <div style={{ color: 'var(--text-tertiary)', fontSize: '11px', marginTop: 4 }}>
                {t('picker.personalLangDesc', 'Pre-selected as the manuscript language of new projects.')}
              </div>
            </div>
          </div>
        ) : (
        <div style={{ overflowY: 'auto', paddingInline: '20px', paddingBottom: '20px', display: 'flex', flexDirection: 'column', gap: 20 }}>
          {/* ── General / Accessibility (app-level) ── */}
          <section>
            <h3 style={{ color: 'var(--text-secondary)', fontSize: '12px', textTransform: 'uppercase', letterSpacing: '1px', margin: '0 0 12px 0', borderBottom: '1px solid var(--border-subtle)', paddingBottom: 8 }}>
              {t('picker.generalSection', 'General')}
            </h3>
            <ToggleRow
              label={t('settings.dyslexiaMode', 'OpenDyslexic Font Mode')}
              desc={t('settings.dyslexiaModeDesc', 'Override all fonts with OpenDyslexic to improve readability for some users.')}
              on={dyslexia}
              onToggle={() => { const next = !dyslexia; setDyslexia(next); writeDyslexia(next) }}
              t={t}
            />
            <ToggleRow
              label={t('settings.doubleEnter', 'Double Enter for new paragraph')}
              desc={t('settings.doubleEnterDesc', 'The first Enter starts a new line, and a second Enter makes a new paragraph, like the phone app. Lists and headings aren\'t affected.')}
              on={doubleEnter}
              onToggle={toggleDoubleEnter}
              t={t}
            />
          </section>

          {/* ── Updates (the browser version is always current) ── */}
          {!import.meta.env.VITE_FLESHNOTE_WEB && (
            <section>
              <h3 style={{ color: 'var(--text-secondary)', fontSize: '12px', textTransform: 'uppercase', letterSpacing: '1px', margin: '0 0 12px 0', borderBottom: '1px solid var(--border-subtle)', paddingBottom: 8 }}>
                {t('picker.updatesSection', 'Updates')}
              </h3>
              <ToggleRow
                label={t('picker.nightlyToggle', 'Download unstable builds')}
                desc={t('picker.nightlyDesc', 'Get new features early, every few days to a month, and expect more bugs. Back up your projects first: a newer build may change a project so that older versions can\'t open it. Turning this off keeps your current build until a newer stable release arrives.')}
                on={nightly}
                onToggle={toggleNightly}
                t={t}
              />
            </section>
          )}

          {/* ── Sealed Pentimento ── */}
          <section>
            <h3 style={{ color: 'var(--text-secondary)', fontSize: '12px', textTransform: 'uppercase', letterSpacing: '1px', margin: '0 0 12px 0', borderBottom: '1px solid var(--border-subtle)', paddingBottom: 8 }}>
              {t('pentimento.sectionTitle', 'Sealed Pentimento (Proof of Process)')}
            </h3>
            <p style={{ color: 'var(--text-tertiary)', fontSize: '12px', lineHeight: 1.6, margin: '0 0 12px 0' }}>
              {t('pentimento.settingsDesc', 'Timestamps your writing history so it can be verified as human-made. Only 64-character hashes leave this machine — never your prose.')}
            </p>
            <ToggleRow
              label={t('pentimento.settingsToggle', 'Verification anchoring')}
              desc={t('pentimento.settingsToggleDesc', 'Seals session hashes with a signed timestamp')}
              on={verified}
              onToggle={toggleVerified}
              t={t}
            />
            <ToggleRow
              label={t('pentimento.settingsExternal', 'Independent external timestamp')}
              desc={t('pentimento.settingsExternalDesc', 'Also cross-signs hashes with a public RFC 3161 authority as a second opinion')}
              on={external}
              onToggle={toggleExternal}
              t={t}
            />
            <div style={{ marginTop: 12 }}>
              <label style={{ color: 'var(--text-tertiary)', fontSize: '11px', fontFamily: 'var(--font-mono)', textTransform: 'uppercase', letterSpacing: '0.08em', display: 'block', marginBottom: 6 }}>
                {t('pentimento.settingsTsaUrl', 'Timestamping endpoint (self-hosting)')}
              </label>
              <input
                type="text"
                defaultValue={tsaUrl}
                onBlur={(e) => commitUrl(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') e.target.blur() }}
                placeholder={DEFAULT_TSA_URL}
                style={{
                  width: '100%', padding: '8px 10px', backgroundColor: 'var(--bg-elevated)',
                  border: '1px solid var(--border-subtle)', color: 'var(--text-primary)',
                  fontFamily: 'var(--font-mono)', fontSize: '12px', boxSizing: 'border-box',
                }}
              />
            </div>
          </section>

          {/* ── FleshNote Account ── */}
          <section>
            <h3 style={{ color: 'var(--text-secondary)', fontSize: '12px', textTransform: 'uppercase', letterSpacing: '1px', margin: '0 0 12px 0', borderBottom: '1px solid var(--border-subtle)', paddingBottom: 8 }}>
              {t('picker.accountSection', 'Account')}
            </h3>
            {platformStatus?.logged_in ? (() => {
              const handle = platformStatus.user?.handle || platformStatus.user?.username || ''
              const displayName = platformStatus.user?.display_name || platformStatus.user?.name || (platformStatus.user?.handle && platformStatus.user?.username && platformStatus.user.username !== platformStatus.user.handle ? platformStatus.user.username : '')
              return (
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ color: 'var(--text-primary)', fontSize: '13px', display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      <span style={{ fontFamily: 'var(--font-mono)' }}>{handle ? `@${handle}` : t('picker.accountFleshnote', 'FleshNote Account')}</span>
                      {displayName && displayName !== handle && (
                        <span style={{ color: 'var(--text-secondary)' }}>{displayName}</span>
                      )}
                      {platformStatus.storage === 'memory' && (
                        <span style={{ color: 'var(--text-tertiary)', fontSize: '11px' }}>
                          ({t('picker.accountMemoryOnly', 'memory only')})
                        </span>
                      )}
                    </div>
                    <div style={{ color: 'var(--text-tertiary)', fontSize: '11px', marginTop: 2 }}>
                      {(platformStatus.base_url || 'https://app.fleshnote.org').replace(/^https?:\/\//, '')}
                    </div>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
                    <button
                      type="button"
                      onClick={handleOpenDashboard}
                      style={{
                        padding: '8px 12px', backgroundColor: 'transparent', color: 'var(--text-secondary)',
                        border: '1px solid var(--border-subtle)', cursor: 'pointer',
                        fontFamily: 'var(--font-mono)', fontSize: '11px', textTransform: 'uppercase', letterSpacing: '1px',
                      }}
                    >
                      {t('picker.accountDashboard', 'Open dashboard')}
                    </button>
                    <button
                      type="button"
                      onClick={handlePlatformLogout}
                      disabled={authBusy !== 'idle'}
                      style={{
                        padding: '8px 12px', backgroundColor: 'transparent', color: 'var(--text-secondary)',
                        border: '1px solid var(--border-subtle)', cursor: authBusy !== 'idle' ? 'not-allowed' : 'pointer',
                        opacity: authBusy !== 'idle' ? 0.6 : 1,
                        fontFamily: 'var(--font-mono)', fontSize: '11px', textTransform: 'uppercase', letterSpacing: '1px',
                      }}
                    >
                      {t('picker.accountLogout', 'Log Out')}
                    </button>
                  </div>
                </div>
              )
            })() : (
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
                <div>
                  <div style={{ color: 'var(--text-primary)', fontSize: '13px' }}>
                    {t('picker.accountFleshnote', 'FleshNote Account')}
                  </div>
                  <div style={{ color: 'var(--text-tertiary)', fontSize: '11px', marginTop: 2 }}>
                    {authBusy === 'waiting'
                      ? t('picker.accountWaiting', 'Waiting for browser…')
                      : t('picker.accountConnectDesc', 'Connect to app.fleshnote.org')}
                  </div>
                </div>
                {authBusy === 'waiting' ? (
                  <button
                    type="button"
                    onClick={handlePlatformCancel}
                    style={{
                      padding: '8px 16px', backgroundColor: 'transparent', color: 'var(--text-secondary)',
                      border: '1px solid var(--border-subtle)', cursor: 'pointer',
                      fontFamily: 'var(--font-mono)', fontSize: '11px', textTransform: 'uppercase', letterSpacing: '1px',
                    }}
                  >
                    {t('common.cancel', 'Cancel')}
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={handlePlatformLogin}
                    disabled={!window.api?.platformLogin}
                    style={{
                      padding: '8px 16px',
                      backgroundColor: window.api?.platformLogin ? 'var(--accent-amber)' : 'transparent',
                      color: window.api?.platformLogin ? 'var(--bg-deep)' : 'var(--text-tertiary)',
                      border: window.api?.platformLogin ? 'none' : '1px solid var(--border-subtle)',
                      cursor: window.api?.platformLogin ? 'pointer' : 'not-allowed',
                      fontFamily: 'var(--font-mono)', fontSize: '11px', fontWeight: 600,
                      textTransform: 'uppercase', letterSpacing: '1px',
                    }}
                  >
                    {t('picker.accountLogin', 'Log In')}
                  </button>
                )}
              </div>
            )}
            {authError && (
              <div role="alert" style={{ color: 'var(--accent-red)', fontSize: '11px', marginTop: 8 }}>
                {authError}
              </div>
            )}
          </section>
        </div>
        )}
      </div>
    </div>
  )
}

function TextField({ label, desc, value, placeholder, onChange }) {
  return (
    <div>
      <label style={{ color: 'var(--text-tertiary)', fontSize: '11px', fontFamily: 'var(--font-mono)', textTransform: 'uppercase', letterSpacing: '0.08em', display: 'block', marginBottom: 6 }}>
        {label}
      </label>
      <input
        type="text"
        value={value}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
        style={{
          width: '100%', padding: '8px 10px', backgroundColor: 'var(--bg-elevated)',
          border: '1px solid var(--border-subtle)', color: 'var(--text-primary)',
          fontFamily: 'var(--font-sans)', fontSize: '13px', boxSizing: 'border-box',
        }}
      />
      <div style={{ color: 'var(--text-tertiary)', fontSize: '11px', marginTop: 4 }}>{desc}</div>
    </div>
  )
}

function ToggleRow({ label, desc, on, onToggle, t }) {
  return (
    <div onClick={onToggle} style={{
      display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12,
      padding: '10px 12px', backgroundColor: 'var(--bg-surface)', border: '1px solid var(--border-subtle)',
      cursor: 'pointer', marginBottom: 8,
    }}>
      <div>
        <div style={{ color: 'var(--text-primary)', fontSize: '13px' }}>{label}</div>
        <div style={{ color: 'var(--text-tertiary)', fontSize: '11px', marginTop: 2 }}>{desc}</div>
      </div>
      <div style={{
        width: 40, height: 20, flexShrink: 0, padding: 2, boxSizing: 'border-box',
        backgroundColor: on ? 'var(--accent-amber)' : 'var(--bg-elevated)',
        border: `1px solid ${on ? 'var(--accent-amber)' : 'var(--border-subtle)'}`,
        display: 'flex', justifyContent: on ? 'flex-end' : 'flex-start',
      }}>
        <div style={{ width: 14, height: 14, backgroundColor: on ? 'var(--bg-deep)' : 'var(--text-tertiary)' }} />
      </div>
    </div>
  )
}
