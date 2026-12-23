import { useState, useCallback, useEffect, useMemo, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { matchesHotkey } from '../utils/hotkeyMatcher'
import Editor from './Editor'
import EntityInspectorPanel from './ide-panels/EntityInspectorPanel'
import TwistInspectorPanel from './ide-panels/TwistInspectorPanel'
import CharacterInspectorPanel from './ide-panels/CharacterInspectorPanel'
import LocationInspectorPanel from './ide-panels/LocationInspectorPanel'
import GroupInspectorPanel from './ide-panels/GroupInspectorPanel'
import QuickNoteInspectorPanel from './ide-panels/QuickNoteInspectorPanel'
import AnnotationInspectorPanel from './ide-panels/AnnotationInspectorPanel'
import FleshNotePlannerDesktop from './FleshNotePlannerDesktop'
import ProjectSettingsModal from './ProjectSettingsModal'
import { clearEntityHoverCaches } from '../utils/hoverCache'
import ImportModal from './ImportModal'
import ExportModal from './ExportModal'
import SyncModal from './SyncModal'
import RemoteSyncModal from './RemoteSyncModal'
import SyncChooserModal from './SyncChooserModal'
import ExportChooserModal from './ExportChooserModal'
import CloneModal from './CloneModal'
import StatsDashboard from './StatsDashboard'
import EntityManager from './EntityManager'
import WorldbuildAndHistory from './WorldbuildAndHistory'
import JanitorPanel from './JanitorPanel'
import BookSearch from './BookSearch'
import LinkAllDisambiguateModal from './LinkAllDisambiguateModal'
import ReviewsPanel from './ReviewsPanel'
import SendForReviewModal from './SendForReviewModal'
import ReviewImportSummary from './ReviewImportSummary'
import HistoryPanel from './HistoryPanel'
import changelogData from '../changelog.json'
import WelcomeBackPrompt from './WelcomeBackPrompt'
import { maybeOpenPlatformAction } from '../utils/platformErrors'

function getJanitorDismissKey(projectPath, chapterId) {
  let token
  try {
    token = btoa(String(projectPath || '').slice(-20))
  } catch {
    // btoa() throws on non-Latin-1 paths; keep every caller on the same key.
    token = encodeURIComponent(String(projectPath || '').slice(-20))
  }
  return `fn_janitor_dismissed_${token}_${chapterId}`
}

// ─── ICONS ──────────────────────────────────────────────────────────────────

const Icons = {
  Feather: () => (
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
    >
      <path d="M20.24 12.24a6 6 0 0 0-8.49-8.49L5 10.5V19h8.5z" />
      <line x1="16" y1="8" x2="2" y2="22" />
      <line x1="17.5" y1="15" x2="9" y2="15" />
    </svg>
  ),
  X: () => (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
    >
      <line x1="18" y1="6" x2="6" y2="18" />
      <line x1="6" y1="6" x2="18" y2="18" />
    </svg>
  ),
  Maximize: () => (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
    >
      <path d="M8 3H5a2 2 0 0 0-2 2v3m18 0V5a2 2 0 0 0-2-2h-3m0 18h3a2 2 0 0 0 2-2v-3M3 16v3a2 2 0 0 0 2 2h3" />
    </svg>
  ),
  BookOpen: () => (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
    >
      <path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z" />
      <path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z" />
    </svg>
  ),
  Plus: () => (
    <svg
      width="12"
      height="12"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.5"
    >
      <line x1="12" y1="5" x2="12" y2="19" />
      <line x1="5" y1="12" x2="19" y2="12" />
    </svg>
  ),
  Layers: () => (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
    >
      <polygon points="12 2 2 7 12 12 22 7 12 2" />
      <polyline points="2 17 12 22 22 17" />
      <polyline points="2 12 12 17 22 12" />
    </svg>
  ),
  Settings: () => (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z" />
    </svg>
  ),
  Sync: () => (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M21.5 2v6h-6M21.34 15.57a10 10 0 1 1-.57-8.38l5.67-5.67" />
    </svg>
  ),
  FolderOpen: () => (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
    </svg>
  ),
  ChevronDown: () => (
    <svg
      width="12"
      height="12"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <polyline points="6 9 12 15 18 9" />
    </svg>
  ),
  ChevronRight: () => (
    <svg
      width="12"
      height="12"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <polyline points="9 18 15 12 9 6" />
    </svg>
  ),
  Smartphone: () => (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <rect x="5" y="2" width="14" height="20" rx="2" ry="2" />
      <line x1="12" y1="18" x2="12.01" y2="18" />
    </svg>
  ),
  Download: () => (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
      <polyline points="7 10 12 15 17 10" />
      <line x1="12" y1="15" x2="12" y2="3" />
    </svg>
  ),
  Upload: () => (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
      <polyline points="17 8 12 3 7 8" />
      <line x1="12" y1="3" x2="12" y2="15" />
    </svg>
  ),
  FileText: () => (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
      <polyline points="14 2 14 8 20 8" />
      <line x1="16" y1="13" x2="8" y2="13" />
      <line x1="16" y1="17" x2="8" y2="17" />
      <polyline points="10 9 9 9 8 9" />
    </svg>
  ),
  Calendar: () => (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <rect x="3" y="4" width="18" height="18" rx="2" ry="2"></rect>
      <line x1="16" y1="2" x2="16" y2="6"></line>
      <line x1="8" y1="2" x2="8" y2="6"></line>
      <line x1="3" y1="10" x2="21" y2="10"></line>
    </svg>
  ),
  Globe: () => (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
      <circle cx="12" cy="12" r="10"></circle>
      <line x1="2" y1="12" x2="22" y2="12"></line>
      <path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"></path>
    </svg>
  ),
  Users: () => (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
      <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"></path>
      <circle cx="9" cy="7" r="4"></circle>
      <path d="M23 21v-2a4 4 0 0 0-3-3.87"></path>
      <path d="M16 3.13a4 4 0 0 1 0 7.75"></path>
    </svg>
  ),
  Activity: () => (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
      <polyline points="22 12 18 12 15 21 9 3 6 12 2 12"></polyline>
    </svg>
  ),
  Menu: () => (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <line x1="3" y1="12" x2="21" y2="12"></line>
      <line x1="3" y1="6" x2="21" y2="6"></line>
      <line x1="3" y1="18" x2="21" y2="18"></line>
    </svg>
  ),
  Check: () => (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
      <polyline points="20 6 9 17 4 12"></polyline>
    </svg>
  )
}

// ─── MAIN IDE SHELL ─────────────────────────────────────────────────────────

export default function FleshNoteIDE({ projectConfig, projectPath, onCloseProject, onConfigUpdate, incomingReviews }) {
  const { t } = useTranslation()
  const [mainView, setMainView] = useState('editor') // 'editor' | 'planner' | 'calendar'
  const [bookSearchSeed, setBookSearchSeed] = useState({ query: '', showReplace: false, replacement: '', key: 0 })
  const [focusMode, setFocusMode] = useState(null)
  const [chapters, setChapters] = useState([])
  const [activeChapter, setActiveChapter] = useState(null)
  const [chapterContent, setChapterContent] = useState(null)
  const [loading, setLoading] = useState(true)
  const [characters, setCharacters] = useState([])
  const [entities, setEntities] = useState([])
  const [twistIds, setTwistIds] = useState([])
  const [calConfig, setCalConfig] = useState(null)

  const [leftPanelMode, setLeftPanelMode] = useState('chapters')
  // Sub-surface reported by composite views (e.g. worldinfo tabs) for time tracking
  const [worldinfoSurface, setWorldinfoSurface] = useState('worldinfo_timeline')
  const [inspectedEntity, setInspectedEntity] = useState(null)
  const [inspectedTwistId, setInspectedTwistId] = useState(null)
  const [inspectorInitialTab, setInspectorInitialTab] = useState(null)
  const [scrollToWordOffset, setScrollToWordOffset] = useState(null)
  const [scrollToCharTarget, setScrollToCharTarget] = useState(null)
  const [cursorWorldTime, setCursorWorldTime] = useState('')

  const [hoveredChapterId, setHoveredChapterId] = useState(null)
  const [deletingChapter, setDeletingChapter] = useState(null)

  // Welcome-back writing prompt
  const [showWelcomeBack, setShowWelcomeBack] = useState(false)

  // Settings modal state
  const [showSettings, setShowSettings] = useState(false)
  const [showExportModal, setShowExportModal] = useState(false)
  const [showExportChooser, setShowExportChooser] = useState(false)
  const [showSendReview, setShowSendReview] = useState(false)
  const [sendReviewMode, setSendReviewMode] = useState('file')
  const [platformCanSync, setPlatformCanSync] = useState(false)
  const [platformLoggedIn, setPlatformLoggedIn] = useState(false)
  const [showImportModal, setShowImportModal] = useState(false)
  const [showSyncModal, setShowSyncModal] = useState(false)
  const [showRemoteSyncModal, setShowRemoteSyncModal] = useState(false)
  const [showSyncChooser, setShowSyncChooser] = useState(false)
  const [cloneMode, setCloneMode] = useState(null) // 'send' | 'receive' | null
  const [isSaving, setIsSaving] = useState(false)
  const [chapterFileWarning, setChapterFileWarning] = useState(false)

  // UI Toggles & Header Menu
  const [showHeaderMenu, setShowHeaderMenu] = useState(false)
  const [showProgressBar, setShowProgressBar] = useState(() => {
    const saved = localStorage.getItem('fn_showProgressBar')
    return saved !== null ? saved === 'true' : true
  })
  const [showStatusBar, setShowStatusBar] = useState(() => {
    const saved = localStorage.getItem('fn_showStatusBar')
    return saved !== null ? saved === 'true' : true
  })

  // App scale settings
  const [scale, setScale] = useState(1.0)
  const isAltPressed = useRef(false)

  // ── Janitor Panel State ────────────────────────────
  const [janitorCollapsed, setJanitorCollapsed] = useState(
    () => localStorage.getItem('fn_janitorCollapsed') !== 'false' // default closed
  )
  const [janitorSuggestions, setJanitorSuggestions] = useState([])
  const [janitorLoading, setJanitorLoading] = useState(false)
  // Counts finished Janitor runs; each one has just filled the paragraph cache,
  // so the editor's Story Pulse gutter refetches its scores then (never per keystroke)
  const [janitorRuns, setJanitorRuns] = useState(0)
  const [janitorFocusSignal, setJanitorFocusSignal] = useState(0)
  const janitorActionsRef = useRef(null)
  const lastAnalyzedHtmlRef = useRef('')
  const lastAnalyzedChapterRef = useRef(null)
  const currentChapterIdRef = useRef(null)
  currentChapterIdRef.current = activeChapter?.id
  const [linkAllRunning, setLinkAllRunning] = useState(false)
  const [linkAllNotice, setLinkAllNotice] = useState(null)
  const [linkAllDisambig, setLinkAllDisambig] = useState(null)

  // ── History (rollback) Panel State ──────────────────
  // Shares the right rail with the Janitor: opening one collapses the other.
  const [historyCollapsed, setHistoryCollapsed] = useState(
    () => localStorage.getItem('fn_historyCollapsed') !== 'false' // default closed
  )
  // Reviews handed back by beta readers; the panel only shows up once there are some
  const [reviewsCollapsed, setReviewsCollapsed] = useState(true)
  const [reviewsData, setReviewsData] = useState({ reviews: [], notes: [], copies: [] })
  const toggleJanitorPanel = useCallback(() => {
    setJanitorCollapsed(prev => {
      const next = !prev
      localStorage.setItem('fn_janitorCollapsed', next)
      if (!next) { setHistoryCollapsed(true); localStorage.setItem('fn_historyCollapsed', 'true'); setReviewsCollapsed(true) }
      return next
    })
  }, [])
  const toggleHistoryPanel = useCallback(() => {
    setHistoryCollapsed(prev => {
      const next = !prev
      localStorage.setItem('fn_historyCollapsed', next)
      if (!next) { setJanitorCollapsed(true); localStorage.setItem('fn_janitorCollapsed', 'true'); setReviewsCollapsed(true) }
      return next
    })
  }, [])
  const openReviewsPanel = useCallback((open = true) => {
    setReviewsCollapsed(!open)
    if (open) {
      setJanitorCollapsed(true); localStorage.setItem('fn_janitorCollapsed', 'true')
      setHistoryCollapsed(true); localStorage.setItem('fn_historyCollapsed', 'true')
    }
  }, [])
  const refreshReviews = useCallback(async () => {
    if (!projectPath) return
    try {
      const [res, sent] = await Promise.all([
        window.api.reviewNotes({ project_path: projectPath }),
        window.api.reviewCopies({ project_path: projectPath }),
      ])
      if (res?.status === 'ok') setReviewsData({ reviews: res.reviews || [], notes: res.notes || [], copies: sent?.copies || [] })
    } catch (err) {
      console.error('Failed to load reviews', err)
    }
  }, [projectPath])
  useEffect(() => { refreshReviews() }, [refreshReviews])
  useEffect(() => {
    if (!window.api?.platformGetStatus || !window.api?.platformPullFeedback) return
    window.api.platformGetStatus().then((st) => {
      setPlatformCanSync(!st?.web_unsupported)
      setPlatformLoggedIn(Boolean(st?.logged_in))
    }).catch(() => {})
  }, [])
  const [reviewImportResults, setReviewImportResults] = useState(null)
  const [pullingOnline, setPullingOnline] = useState(false)
  const [pullStatus, setPullStatus] = useState(null)
  const handleHistoryRestored = useCallback((contentHtml, wordCount, chapId) => {
    const cid = chapId || activeChapter?.id
    if (!cid) return
    // Bump _rev so Editor's setContent effect reloads the restored prose.
    setChapterContent(prev => (prev && prev.id === cid)
      ? { ...prev, content: contentHtml, word_count: wordCount, _rev: Date.now() }
      : prev)
    setChapters(prev => prev.map(ch => (ch.id === cid ? { ...ch, word_count: wordCount } : ch)))
  }, [activeChapter])

  // ── IDE-level configurable hotkeys ────────────────
  const [ideHotkeys, setIdeHotkeys] = useState({ janitor_open: 'Alt+j', book_search: 'Ctrl+Shift+f', focus_normal: 'Alt+f' })
  const janitorPanelActivityRef = useRef(0) // timestamp of last user interaction inside the panel
  const janitorPendingRetryRef = useRef(null) // deferred retry when panel is active

  // ── Stat Tracking: Time Auditing & Sprint Recovery ────────
  const lastTickTimeRef = useRef(Date.now())
  const processedSprintRef = useRef(null)

  // Check for abandoned sprint on load
  useEffect(() => {
    if (projectPath && projectConfig?.active_sprint) {
      if (processedSprintRef.current !== projectConfig.active_sprint) {
        processedSprintRef.current = projectConfig.active_sprint
        // App was closed during a sprint
        window.api.updateStat({
          project_path: projectPath,
          stat_key: 'sprints_abandoned',
          increment_by: 1
        })
        window.api.updateProjectConfig(projectPath, 'active_sprint', '', 'string')
      }
    }
  }, [projectPath, projectConfig?.active_sprint])

  // Welcome-back prompt: show if last open was 24h+ ago
  useEffect(() => {
    if (loading || !projectPath) return
    const now = Date.now()
    const lastOpened = projectConfig?.last_opened_at
    // Update the timestamp immediately so the next launch uses today's value
    window.api.updateProjectConfig(projectPath, 'last_opened_at', now.toString(), 'string').catch(() => { })
    if (lastOpened && (now - parseInt(lastOpened)) > 24 * 60 * 60 * 1000) {
      setShowWelcomeBack(true)
    }
  }, [loading, projectPath])

  // 60-second time tracking tick — one row per day/surface in usage_daily, plus the
  // legacy stats-table counters the dashboard already reads. Ticks only count while
  // the window is focused, and >5 min gaps (system sleep) are skipped entirely.
  useEffect(() => {
    if (!projectPath) return

    const tickInterval = setInterval(() => {
      const now = Date.now()
      const elapsedMs = now - lastTickTimeRef.current
      lastTickTimeRef.current = now

      // If more than 5 minutes elapsed between ticks, the system probably slept.
      // Do not count that as active time.
      if (elapsedMs > 5 * 60 * 1000) return
      // Unfocused window → not actively using the app
      if (document.hasFocus && !document.hasFocus()) return

      // Derived surface for usage_daily
      const surface =
        mainView === 'worldinfo' ? worldinfoSurface :
        mainView === 'entities' ? 'entities' :
        ['editor', 'planner', 'stats'].includes(mainView) ? mainView : 'app'
      window.api.usageTick({ project_path: projectPath, surface, minutes: 1 }).catch(() => { })

      // Generic active time
      window.api.updateStat({ project_path: projectPath, stat_key: 'time_total_minutes', increment_by: 1 })

      // Specific module time (legacy keys, kept for dashboard compatibility)
      if (mainView === 'editor') {
        window.api.updateStat({ project_path: projectPath, stat_key: 'time_editor_minutes', increment_by: 1 })
      } else if (mainView === 'planner') {
        window.api.updateStat({ project_path: projectPath, stat_key: 'time_planner_minutes', increment_by: 1 })
      } else if (mainView === 'stats') {
        window.api.updateStat({ project_path: projectPath, stat_key: 'time_stats_minutes', increment_by: 1 })
      } else if (mainView === 'calendar') {
        window.api.updateStat({ project_path: projectPath, stat_key: 'time_calendar_minutes', increment_by: 1 })
      }
    }, 60000) // 1 minute

    return () => clearInterval(tickInterval)
  }, [projectPath, mainView, worldinfoSurface])

  const toggleFocus = useCallback((mode) => setFocusMode(mode), [])

  const projectName = projectConfig?.project_name || t('ide.untitledProject', 'Untitled Project')

  // ── Load data on mount ──────────────────────────────
  useEffect(() => {
    if (!projectPath) return

    const loadData = async () => {
      try {
        const [chaptersData, charsData, entData, qnData, annData, twistsData, calData] = await Promise.all([
          window.api.getChapters(projectPath),
          window.api.getCharacters(projectPath),
          window.api.getEntities(projectPath),
          window.api.getQuickNotes(projectPath),
          window.api.getAnnotations(projectPath),
          window.api.getTwists(projectPath),
          window.api.getCalendarConfig(projectPath),
        ])

        const chapterList = chaptersData.chapters || []
        setChapters(chapterList)
        setCharacters(charsData.characters || [])
        setTwistIds((twistsData.twists || []).map(tw => tw.id))

        const loadedEntities = entData.entities || []
        const loadedQuickNotes = qnData.quick_notes || []
        const loadedAnnotations = annData.annotations || []
        setEntities([...loadedEntities, ...loadedQuickNotes, ...loadedAnnotations])
        setCalConfig(calData.config || {})

        if (chapterList.length > 0) {
          const writingChapter = chapterList.find((c) => c.status === 'writing')
          const targetChapter = writingChapter || chapterList[chapterList.length - 1]
          await loadChapter(targetChapter)
        }
      } catch (err) {
        console.error('Failed to load project data:', err)
      } finally {
        setLoading(false)
      }
    }

    loadData()
  }, [projectPath])

  // ── Load a specific chapter's content ───────────────
  const loadChapter = async (chapter) => {
    setActiveChapter(chapter)
    try {
      const data = await window.api.loadChapterContent(projectPath, chapter.id)
      setChapterFileWarning(Boolean(data.unsafe_file))
      setChapterContent({
        ...chapter,
        content: data.content || '',
        _rev: Date.now()
      })
    } catch (err) {
      console.error('Failed to load chapter content:', err)
      setChapterFileWarning(false)
      setChapterContent({ ...chapter, content: '', _rev: Date.now() })
    }
  }

  // ── Save chapter content ────────────────────────────
  // chapterId is the chapter the editor was showing when the text was typed: right
  // after a click on another chapter, activeChapter already points at that one.
  const handleEditorUpdate = useCallback(
    async (html, wordCount, chapterId = activeChapter?.id) => {
      if (!chapterId || !projectPath) return
      setIsSaving(true)
      try {
        await window.api.saveChapterContent({
          project_path: projectPath,
          chapter_id: chapterId,
          content: html,
          word_count: wordCount
        })
        setChapters((prev) =>
          prev.map((ch) => (ch.id === chapterId ? { ...ch, word_count: wordCount } : ch))
        )
        // CRITICAL: Sync the local state so navigating back and forth doesn't revert to stale data
        setChapterContent((prev) =>
          (prev && prev.id === chapterId) ? { ...prev, content: html, word_count: wordCount } : prev
        )
      } catch (err) {
        console.error('Failed to save chapter:', err)
        // the backend refuses writes through poisoned filenames (409) —
        // surface it in the status bar just like on load
        if (String(err?.message || err).includes('unsafe filename')) {
          setChapterFileWarning(true)
        }
      } finally {
        // Just a small delay so it doesn't flicker too fast
        setTimeout(() => setIsSaving(false), 1000)
      }
    },
    [activeChapter, projectPath]
  )

  // ── Update chapter metadata (POV, status) ──────────
  const handleChapterMetaUpdate = useCallback(
    async (updates) => {
      if (!activeChapter || !projectPath) return
      try {
        const data = await window.api.updateChapter({
          project_path: projectPath,
          chapter_id: activeChapter.id,
          ...updates
        })
        const updated = data.chapter
        if (updated) {
          setChapters((prev) =>
            prev.map((ch) => (ch.id === updated.id ? { ...ch, ...updated } : ch))
          )
          setActiveChapter((prev) => ({ ...prev, ...updated }))
          setChapterContent((prev) => (prev ? { ...prev, ...updated } : prev))
        }
      } catch (err) {
        console.error('Failed to update chapter:', err)
      }
    },
    [activeChapter, projectPath]
  )

  // ── Create a new chapter ────────────────────────────
  const handleCreateChapter = async () => {
    try {
      const nextNum =
        chapters.length > 0 ? Math.max(...chapters.map((c) => c.chapter_number)) + 1 : 1
      const data = await window.api.createChapter({
        project_path: projectPath,
        title: `Chapter ${nextNum}`,
        chapter_number: nextNum,
        target_word_count: parseInt(projectConfig?.default_chapter_target) || 4000,
        status: 'writing'
      })
      const newChapter = data.chapter
      setChapters((prev) => [...prev, newChapter])
      await loadChapter(newChapter)
    } catch (err) {
      console.error('Failed to create chapter:', err)
    }
  }

  const reloadChaptersList = async () => {
    try {
      const data = await window.api.getChapters(projectPath)
      setChapters(data.chapters || [])
    } catch (err) {
      console.error('Failed to reload chapters', err)
    }
  }

  const handleInsertChapter = async (anchorId, direction) => {
    try {
      const data = await window.api.insertChapter({
        project_path: projectPath,
        anchor_chapter_id: anchorId,
        direction
      })
      await reloadChaptersList()
      await loadChapter(data.chapter)
    } catch (err) {
      console.error('Failed to insert', err)
    }
  }

  const handleDeleteChapterConfirm = async () => {
    if (!deletingChapter) return
    try {
      await window.api.deleteChapter({
        project_path: projectPath,
        chapter_id: deletingChapter.id
      })
      setDeletingChapter(null)
      await reloadChaptersList()

      // If we deleted the active chapter, clear editor or load first available
      if (activeChapter?.id === deletingChapter.id) {
        setChapterContent(null)
        setActiveChapter(null)
      }
    } catch (err) {
      console.error('Failed to delete', err)
    }
  }

  // ── Entity click handler (from editor) ─────────────
  const handleEntityClick = useCallback(
    (entityRef) => {
      // entityRef = { type: 'character', id: 5, tab?: 'knowledge' | 'relationships' }
      const entity = entities.find(
        (e) => String(e.id) === String(entityRef.id) && e.type === entityRef.type
      )
      if (entity) {
        setInspectedEntity(entity)
        setLeftPanelMode('entity')
        if (entityRef.tab) {
          setInspectorInitialTab(entityRef.tab)
        } else {
          setInspectorInitialTab(null)
        }
      }
    },
    [entities]
  )

  const handleBackToChapters = useCallback(() => {
    setLeftPanelMode('chapters')
    setInspectedEntity(null)
    setInspectedTwistId(null)
  }, [])

  // A board to open in World & History, focused on one node ({ boardId, nodeId, at }).
  const [boardFocus, setBoardFocus] = useState(null)
  useEffect(() => {
    const onOpenBoard = (e) => {
      setBoardFocus({ ...e.detail, at: Date.now() })
      setMainView('worldinfo')
    }
    window.addEventListener('openSketchboard', onOpenBoard)
    return () => window.removeEventListener('openSketchboard', onOpenBoard)
  }, [])

  useEffect(() => {
    const onForceBack = () => handleBackToChapters()
    window.addEventListener('forceBackToChapters', onForceBack)
    return () => window.removeEventListener('forceBackToChapters', onForceBack)
  }, [handleBackToChapters])

  // ── Twist click handler (from editor) ───────────────
  const handleTwistClick = useCallback(
    (twistRef) => {
      // twistRef = { twistType: 'twist'|'foreshadow', twistId: 5 }
      setInspectedTwistId(twistRef.twistId)
      setLeftPanelMode('twist')
    },
    []
  )

  // ── Navigate to mark (from inspector click) ────────
  const handleNavigateToMark = useCallback(
    async ({ chapterId, wordOffset }) => {
      const targetChapter = chapters.find(ch => String(ch.id) === String(chapterId))
      if (!targetChapter) return
      // Load the chapter if it's not the current one
      if (!activeChapter || String(activeChapter.id) !== String(chapterId)) {
        await loadChapter(targetChapter)
      }
      // Signal editor to scroll to word offset
      setScrollToWordOffset({ wordOffset, timestamp: Date.now() })
    },
    [chapters, activeChapter]
  )

  // Open an entity's inspector from elsewhere ({ type, id, tab?, mark? }), e.g. a live line on a
  // sketchboard. Leaves the current view for the editor; mark scrolls the text to that spot.
  useEffect(() => {
    const onOpen = (e) => {
      const { mark, ...ref } = e.detail || {}
      setMainView('editor')
      handleEntityClick(ref)
      if (mark) handleNavigateToMark(mark)
    }
    window.addEventListener('openInInspector', onOpen)
    return () => window.removeEventListener('openInInspector', onOpen)
  }, [handleEntityClick, handleNavigateToMark])

  // ── Open a paragraph from the planner's Story Pulse lane ──
  // charOffset is the editor text coordinate the Janitor uses; the Editor
  // applies the target once the chapter's content has loaded.
  const handleOpenParagraph = useCallback(
    async (chapterId, charOffset, snippet) => {
      const targetChapter = chapters.find(ch => String(ch.id) === String(chapterId))
      if (!targetChapter) return
      setMainView('editor')
      if (!activeChapter || String(activeChapter.id) !== String(chapterId)) {
        await loadChapter(targetChapter)
      }
      setScrollToCharTarget({ chapterId, charOffset, snippet, showPulse: true, timestamp: Date.now() })
    },
    [chapters, activeChapter]
  )
  const clearCharTarget = useCallback(() => setScrollToCharTarget(null), [])

  const handleBookSearchNavigate = useCallback(async ({ chapterId, wordOffset, charOffset, match }) => {
    const targetChapter = chapters.find(ch => String(ch.id) === String(chapterId))
    if (!targetChapter) return
    setMainView('editor')
    if (!activeChapter || String(activeChapter.id) !== String(chapterId)) {
      await loadChapter(targetChapter)
    }
    if (charOffset != null) {
      setScrollToCharTarget({
        chapterId,
        charOffset,
        snippet: match || '',
        timestamp: Date.now()
      })
    } else if (wordOffset != null) {
      setScrollToWordOffset({ wordOffset, timestamp: Date.now() })
    }
  }, [chapters, activeChapter])

  // ── Review notes ───────────────────────────────────
  const handleOpenReviewNote = useCallback(async (note) => {
    const target = chapters.find(ch => String(ch.id) === String(note.chapter_id))
    if (!target) return
    setMainView('editor')
    if (!activeChapter || String(activeChapter.id) !== String(note.chapter_id)) await loadChapter(target)
    setScrollToCharTarget({
      chapterId: note.chapter_id,
      passage: { texts: [note.anchor_text, note.quote_text], hint: note.anchor_hint || 0 },
      timestamp: Date.now(),
    })
  }, [chapters, activeChapter])
  const handleReviewNoteStatus = useCallback(async (note, status) => {
    setReviewsData(d => ({ ...d, notes: d.notes.map(n => n.id === note.id ? { ...n, status } : n) }))
    try {
      await window.api.setReviewNoteStatus({ project_path: projectPath, id: note.id, status })
    } finally {
      refreshReviews()
    }
  }, [projectPath, refreshReviews])
  const handleApplyReviewSuggestion = useCallback((note) => {
    const replacement = note.category === 'remove' ? '' : (note.suggestion || '')
    const done = janitorActionsRef.current?.replacePassage?.([note.anchor_text, note.quote_text], note.anchor_hint || 0, replacement)
    if (done) handleReviewNoteStatus(note, 'resolved')
    return done
  }, [handleReviewNoteStatus])
  // paths: files opened from outside (double-click, the start screen); none = ask
  const handleImportReviews = useCallback(async (paths) => {
    const res = await window.api.importReviews({ project_path: projectPath, paths: Array.isArray(paths) ? paths : [] })
    if (res?.status === 'cancelled') return
    await refreshReviews()
    if ((res?.results || []).some(r => r.status === 'ok')) openReviewsPanel(true)
    setReviewImportResults(res?.status === 'ok' ? res.results : [{ status: 'error', path: '', message: res?.message }])
  }, [projectPath, refreshReviews, openReviewsPanel])
  // App hands over returned review files it was opened with
  useEffect(() => {
    if (incomingReviews?.paths?.length) handleImportReviews(incomingReviews.paths)
  }, [incomingReviews?.key])
  // Withdraw a locked review copy: it stops opening for everyone who has it
  const handleRevokeCopy = useCallback(async (copy) => {
    const res = await window.api.revokeReviewCopy({ project_path: projectPath, id: copy.id })
    await refreshReviews()
    return res?.status === 'ok'
  }, [projectPath, refreshReviews])
  const handleDeleteReceivedReview = useCallback(async (review) => {
    await window.api.deleteReceivedReview({ project_path: projectPath, id: review.id })
    refreshReviews()
  }, [projectPath, refreshReviews])
  const handlePullOnlineReviews = useCallback(async () => {
    if (!projectPath || !window.api?.platformPullFeedback) return
    setPullingOnline(true)
    setPullStatus(null)
    try {
      const res = await window.api.platformPullFeedback({
        project_path: projectPath,
        desktop_id: projectConfig?.project_id || '',
      })
      if (res?.status === 'ok') {
        if (res.unpublished) {
          setPullStatus({
            isError: false,
            message: t('reviews.pullUnpublished', 'Uploaded (v{{version}}), but reviewers have not published any feedback yet.', { version: res.version || 1 }),
            url: res.feedback_url,
          })
          openReviewsPanel(true)
          return
        }
        await refreshReviews()
        openReviewsPanel(true)
        if ((res.results || []).length > 0) {
          setReviewImportResults(res.results)
        } else {
          setPullStatus({
            isError: false,
            message: t('reviews.pullEmpty', 'No feedback notes or scores found yet.'),
            url: res.feedback_url,
          })
        }
        return
      }
      if (res?.code === 'not_logged_in') {
        setPullStatus({
          isError: true,
          message: t('reviews.pullSignIn', 'Log in to app.fleshnote.org (Options → Send for review…) before pulling online feedback.'),
        })
        openReviewsPanel(true)
        return
      }
      const actionUrl = maybeOpenPlatformAction(res)
      setPullStatus({
        isError: true,
        message: res?.message || t('reviews.pullFailed', 'Could not fetch online feedback.'),
        ...(actionUrl ? { url: actionUrl } : {}),
      })
      openReviewsPanel(true)
    } catch (err) {
      setPullStatus({
        isError: true,
        message: err?.message || t('reviews.pullFailed', 'Could not fetch online feedback.'),
      })
      openReviewsPanel(true)
    } finally {
      setPullingOnline(false)
    }
  }, [projectPath, projectConfig?.project_id, refreshReviews, openReviewsPanel, t])
  const openReviewNotes = reviewsData.notes.filter(n => n.status === 'open').length

  // ── Refresh entities (after creating new ones) ─────
  const handleEntitiesChanged = useCallback(async () => {
    if (!projectPath) return
    try {
      const [entData, charsData, qnData, annData, twistsData] = await Promise.all([
        window.api.getEntities(projectPath),
        window.api.getCharacters(projectPath),
        window.api.getQuickNotes(projectPath),
        window.api.getAnnotations(projectPath),
        window.api.getTwists(projectPath)
      ])
      const loadedEntities = entData.entities || []
      const loadedQuickNotes = qnData.quick_notes || []
      const loadedAnnotations = annData.annotations || []
      setEntities([...loadedEntities, ...loadedQuickNotes, ...loadedAnnotations])
      setCharacters(charsData.characters || [])
      setTwistIds((twistsData.twists || []).map(tw => tw.id))
    } catch (err) {
      console.error('Failed to refresh entities/twists:', err)
    }
  }, [projectPath])

  // Entities made outside the entity manager (a sketchboard node made into one).
  useEffect(() => {
    const onChanged = () => handleEntitiesChanged()
    window.addEventListener('entitiesChanged', onChanged)
    return () => window.removeEventListener('entitiesChanged', onChanged)
  }, [handleEntitiesChanged])

  // While a sync or a clone is open, the editor records nothing: its session is
  // sealed with this device's text first, and a new one starts after the sync
  // (and the reload of the open chapter) is done.
  const syncPauseRef = useRef(null)
  const pauseRecordingForSync = useCallback(() => {
    if (!syncPauseRef.current) {
      syncPauseRef.current = Promise.resolve(janitorActionsRef.current?.pauseRecording?.()).catch(() => {})
    }
    return syncPauseRef.current
  }, [])
  const syncOpen = showSyncModal || showRemoteSyncModal || cloneMode === 'send'
  useEffect(() => {
    if (syncOpen) {
      pauseRecordingForSync()
    } else if (syncPauseRef.current) {
      const paused = syncPauseRef.current
      syncPauseRef.current = null
      paused.then(() => janitorActionsRef.current?.resumeRecording?.())
    }
  }, [syncOpen, pauseRecordingForSync])

  const handleImportDataChanged = useCallback(async () => {
    await Promise.all([reloadChaptersList(), handleEntitiesChanged()])
    // A sync can change the open chapter's prose on disk. Reload it, or the
    // editor keeps the old text and its next autosave writes it back.
    if (!activeChapter || !projectPath) return
    try {
      const data = await window.api.loadChapterContent(projectPath, activeChapter.id)
      const fresh = data?.content ?? ''
      setChapterContent(prev => (prev && prev.id === activeChapter.id && prev.content !== fresh)
        ? { ...prev, content: fresh, _rev: Date.now() }
        : prev)
    } catch (err) {
      console.error('Failed to reload the open chapter after sync:', err)
    }
  }, [handleEntitiesChanged, activeChapter, projectPath])

  // ── Janitor Analysis ──────────────────────────────
  // Single source of truth for the dismissal key, shared with JanitorPanel so a
  // click always writes to the same place the panel reads from.
  const janitorDismissKey = useMemo(
    () => getJanitorDismissKey(projectPath, activeChapter?.id),
    [projectPath, activeChapter?.id]
  )
  // `latestHtml` is the editor's current HTML; chapterContent lags it by the
  // save debounce, so without it the Janitor analyzed the previous version.
  const triggerJanitorAnalysis = useCallback(async (latestHtml) => {
    if (focusMode) {
      console.debug('[janitor] skip: focus mode')
      return
    }
    if (!activeChapter || !projectPath) {
      console.debug('[janitor] skip: no chapter or project path')
      return
    }
    if (mainView !== 'editor') {
      console.debug('[janitor] skip: not in editor view', mainView)
      return
    }
    const htmlToAnalyze = typeof latestHtml === 'string' ? latestHtml : chapterContent?.content
    if (!htmlToAnalyze) {
      console.debug('[janitor] skip: empty chapter content', activeChapter.id)
      return
    }
    // Only skip when this same chapter's content was already analysed.
    if (htmlToAnalyze === lastAnalyzedHtmlRef.current &&
        activeChapter.id === lastAnalyzedChapterRef.current) {
      console.debug('[janitor] skip: unchanged content', activeChapter.id)
      return
    }
    // Don't refresh while user is actively browsing the panel — defer until they're done
    const wait = 8000 - (Date.now() - janitorPanelActivityRef.current)
    if (wait > 0) {
      if (janitorPendingRetryRef.current) clearTimeout(janitorPendingRetryRef.current)
      console.debug('[janitor] deferring analysis while the panel is active', activeChapter.id, `${Math.round(wait)}ms`)
      janitorPendingRetryRef.current = setTimeout(() => triggerJanitorAnalysis(htmlToAnalyze), 8000)
      return
    }

    const requestedChapterId = activeChapter.id
    setJanitorLoading(true)
    try {
      const result = await window.api.janitorAnalyze({
        project_path: projectPath,
        chapter_id: requestedChapterId,
        html: htmlToAnalyze,
        language: projectConfig?.story_language || 'en',
        confidence_threshold: projectConfig?.janitor_sdt_confidence ?? 0.5,
      })
      if (currentChapterIdRef.current !== requestedChapterId) {
        console.debug('[janitor] discarding result for stale chapter', requestedChapterId, 'current', currentChapterIdRef.current)
        return
      }
      if (result?.status === 'ok') {
        const suggestions = result.suggestions || []
        const byType = suggestions.reduce((acc, s) => {
          acc[s.type] = (acc[s.type] || 0) + 1
          return acc
        }, {})
        let dismissed
        try {
          dismissed = new Set(JSON.parse(localStorage.getItem(janitorDismissKey) || '[]').map(i => i.id))
        } catch {
          dismissed = new Set()
          console.warn('[janitor] could not read dismissals for', janitorDismissKey)
        }
        const visible = suggestions.filter(s => !dismissed.has(s.id))
        console.debug('[janitor] analysed', requestedChapterId, {
          generated: suggestions.length,
          byType,
          dismissed: suggestions.length - visible.length,
          visible: visible.length,
          linkToggleEnabled: projectConfig?.janitor_show_link_existing !== false,
        })
        lastAnalyzedHtmlRef.current = htmlToAnalyze
        lastAnalyzedChapterRef.current = requestedChapterId
        setJanitorSuggestions(visible)
        setJanitorRuns(n => n + 1)
      } else {
        console.error('[janitor] backend analysis failed', requestedChapterId, result?.error || result)
      }
    } catch (err) {
      console.error('[janitor] analysis request failed', requestedChapterId, err)
    } finally {
      setJanitorLoading(false)
    }
  }, [focusMode, activeChapter, projectPath, chapterContent, mainView, projectConfig, janitorDismissKey])

  const handleJanitorDismiss = useCallback((suggestion) => {
    if (!projectPath || !activeChapter) return
    const existing = JSON.parse(localStorage.getItem(janitorDismissKey) || '[]')
    existing.push({ id: suggestion.id })
    localStorage.setItem(janitorDismissKey, JSON.stringify(existing))
    setJanitorSuggestions(prev => prev.filter(s => s.id !== suggestion.id))
  }, [projectPath, activeChapter, janitorDismissKey])

  const handleJanitorAccept = useCallback(async (suggestion) => {
    const actions = janitorActionsRef.current
    if (!actions) return

    switch (suggestion.type) {
      case 'link_existing':
        actions.linkEntityAtOffset(suggestion.char_offset, suggestion.matched_text, suggestion.entity_type, suggestion.entity_id)
        break
      case 'create_entity': {
        const createFn = {
          character: window.api.createCharacter,
          location: window.api.createLocation,
          lore: window.api.createLoreEntity,
        }[suggestion.entity_type]
        if (createFn) {
          const result = await createFn({ project_path: projectPath, name: suggestion.matched_text })
          // Each API returns the id nested: { character: {id} }, { location: {id} }, { entity: {id} }
          const newId = result?.character?.id ?? result?.location?.id ?? result?.entity?.id
          if (newId) {
            actions.linkEntityAtOffset(suggestion.char_offset, suggestion.matched_text, suggestion.entity_type, newId)
            handleEntitiesChanged()
            // Reset last-analyzed so the next trigger re-analyzes with the newly created entity
            lastAnalyzedHtmlRef.current = ''
          }
        }
        break
      }
      case 'alias':
        await window.api.addEntityAlias({
          project_path: projectPath,
          entity_type: suggestion.entity_type,
          entity_id: suggestion.entity_id,
          alias: suggestion.matched_text
        })
        handleEntitiesChanged()
        break
      case 'typo':
      case 'synonym':
        if (suggestion.replacement) {
          actions.replaceAtOffset(suggestion.char_offset, suggestion.matched_text, suggestion.replacement)
        }
        break
      case 'show_dont_tell':
      case 'pacing':
        actions.navigateToCharOffset(suggestion.char_offset, suggestion.matched_text || '')
        break
      case 'five_senses':
      case 'readability':
        // Advisory only — just dismiss
        break
    }
    handleJanitorDismiss(suggestion)
  }, [janitorActionsRef, projectPath, handleEntitiesChanged, handleJanitorDismiss])

  const applyLinkAllBatch = useCallback((links) => {
    const actions = janitorActionsRef.current
    if (!actions?.applyEntityLinksBatch || !links?.length) {
      setLinkAllNotice({ count: 0, empty: true })
      return
    }
    const applied = actions.applyEntityLinksBatch(links)
    if (applied.length > 0) {
      lastAnalyzedHtmlRef.current = ''
      const requestedKeys = new Set(
        links.map(l => `${l.char_offset}|${(l.matched_text || '').toLowerCase()}`)
      )
      setJanitorSuggestions(prev =>
        prev.filter(
          s => !(s.type === 'link_existing' && requestedKeys.has(`${s.char_offset}|${(s.matched_text || '').toLowerCase()}`))
        )
      )
      setLinkAllNotice({ count: applied.length, appliedLinks: applied })
    } else {
      setLinkAllNotice({ count: 0, empty: true })
    }
  }, [janitorActionsRef])

  const handleLinkAll = useCallback(async () => {
    if (linkAllRunning || !activeChapter || !projectPath || focusMode) return
    const html = janitorActionsRef.current?.getHTML?.() ?? chapterContent?.content
    if (!html) {
      setLinkAllNotice({ count: 0, empty: true })
      return
    }
    const requestedChapterId = activeChapter.id
    setLinkAllRunning(true)
    setLinkAllNotice(null)
    try {
      const result = await window.api.janitorLinkAll({
        project_path: projectPath,
        chapter_id: requestedChapterId,
        html,
        language: projectConfig?.story_language || 'en',
      })
      if (currentChapterIdRef.current !== requestedChapterId) return
      if (result?.status === 'ok') {
        const autoLinks = result.auto_links || []
        const ambiguous = result.ambiguous || []
        if (ambiguous.length > 0) {
          setLinkAllDisambig({ chapterId: requestedChapterId, autoLinks, ambiguous })
        } else if (autoLinks.length > 0) {
          applyLinkAllBatch(autoLinks)
        } else {
          setLinkAllNotice({ count: 0, empty: true })
        }
      } else {
        console.error('[janitor] link-all failed', requestedChapterId, result?.error || result)
      }
    } catch (err) {
      console.error('[janitor] link-all request failed', requestedChapterId, err)
    } finally {
      setLinkAllRunning(false)
    }
  }, [linkAllRunning, activeChapter, projectPath, focusMode, chapterContent, projectConfig, janitorActionsRef, applyLinkAllBatch])

  const handleUndoLinkAll = useCallback(() => {
    const appliedLinks = linkAllNotice?.appliedLinks
    let didUndo = false
    if (appliedLinks?.length) {
      const undone = janitorActionsRef.current?.undoEntityLinksBatch?.(appliedLinks)
      if (undone) {
        didUndo = true
        lastAnalyzedHtmlRef.current = ''
        janitorPanelActivityRef.current = 0
      }
    }
    setLinkAllNotice(null)
    if (didUndo) {
      triggerJanitorAnalysis(janitorActionsRef.current?.getHTML?.())
    }
  }, [linkAllNotice, janitorActionsRef, triggerJanitorAnalysis])

  const handleEditorUserEdit = useCallback(() => setLinkAllNotice(prev => (prev ? null : prev)), [])

  // Clear janitor on chapter change or focus mode entry
  useEffect(() => {
    if (janitorPendingRetryRef.current) {
      clearTimeout(janitorPendingRetryRef.current)
      janitorPendingRetryRef.current = null
    }
    setJanitorSuggestions([])
    setJanitorLoading(false)
    lastAnalyzedHtmlRef.current = ''
    lastAnalyzedChapterRef.current = null
    setLinkAllRunning(false)
    setLinkAllNotice(null)
    setLinkAllDisambig(null)
  }, [activeChapter?.id])

  useEffect(() => {
    if (focusMode) {
      setJanitorSuggestions([])
      setJanitorLoading(false)
      setLinkAllRunning(false)
      setLinkAllNotice(null)
      setLinkAllDisambig(null)
    }
  }, [focusMode])

  // ── Load IDE-level hotkeys from global config ─────
  useEffect(() => {
    window.api?.getGlobalConfig?.().then(cfg => {
      if (cfg?.hotkeys) setIdeHotkeys(prev => ({ ...prev, ...cfg.hotkeys }))
    })
    const onChanged = (e) => setIdeHotkeys(prev => ({ ...prev, ...e.detail }))
    window.addEventListener('fleshnote:hotkeys-changed', onChanged)
    return () => window.removeEventListener('fleshnote:hotkeys-changed', onChanged)
  }, [])

  // ── Alt+J global hotkey: open janitor and focus it ────
  useEffect(() => {
    const handleAltJ = (e) => {
      if (matchesHotkey(e, ideHotkeys.janitor_open) && !focusMode) {
        e.preventDefault()
        if (janitorCollapsed) {
          setJanitorCollapsed(false)
          localStorage.setItem('fn_janitorCollapsed', 'false')
          setHistoryCollapsed(true)
          localStorage.setItem('fn_historyCollapsed', 'true')
          setReviewsCollapsed(true)
          setJanitorFocusSignal(s => s + 1)
        } else {
          setJanitorCollapsed(true)
          localStorage.setItem('fn_janitorCollapsed', 'true')
        }
      }
    }
    window.addEventListener('keydown', handleAltJ)
    return () => window.removeEventListener('keydown', handleAltJ)
  }, [focusMode, janitorCollapsed, ideHotkeys.janitor_open])

  const handleOpenBookSearchFromEditor = useCallback(({ query = '', showReplace = false, replacement = '' } = {}) => {
    setBookSearchSeed({ query, showReplace, replacement, key: Date.now() })
    setMainView('booksearch')
  }, [])

  useEffect(() => {
    const handleBookSearch = (e) => {
      if (matchesHotkey(e, ideHotkeys.book_search) && !focusMode) {
        e.preventDefault()
        setMainView(prev => {
          if (prev !== 'booksearch') {
            setBookSearchSeed({ query: '', showReplace: false, replacement: '', key: 0 })
          }
          return 'booksearch'
        })
      }
    }
    window.addEventListener('keydown', handleBookSearch)
    return () => window.removeEventListener('keydown', handleBookSearch)
  }, [focusMode, ideHotkeys.book_search])

  return (
    <>
      {/* ── IDE HEADER TOOLBAR ──────────────────────── */}
      <div className="ide-header-toolbar" style={{ display: 'flex', justifyContent: 'space-between', width: '100%' }}>

        {/* ── LEFT SIDE BUTTONS ── */}
        <div style={{ display: 'flex', gap: 8 }}>
          <button
            className="ide-header-btn"
            title={focusMode?.active ? t('ide.focusModeLocked', 'Finish your sprint to access this') : mainView === 'stats' ? t('ide.backToWriting', 'Back to writing') : t('ide.stats', 'Stats & Analytics')}
            onClick={() => { if (!focusMode?.active) setMainView(mainView === 'stats' ? 'editor' : 'stats') }}
            style={{
              color: focusMode?.active ? 'var(--text-tertiary)' : mainView === 'stats' ? 'var(--accent-amber)' : 'inherit',
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              padding: '0 12px',
              border: !focusMode?.active && mainView === 'stats' ? '1px solid var(--accent-amber)' : 'none',
              borderRadius: 0,
              opacity: focusMode?.active ? 0.4 : 1,
              cursor: focusMode?.active ? 'not-allowed' : 'pointer'
            }}
          >
            <Icons.Activity />
            <span style={{ fontSize: 11, fontFamily: 'var(--font-mono)', textTransform: 'uppercase', letterSpacing: '0.1em' }}>
              {mainView === 'stats' ? t('ide.backToWriting', 'Back to writing') : t('ide.stats', 'Stats & Analytics')}
            </span>
          </button>

          <button
            className="ide-header-btn"
            title={focusMode?.active ? t('ide.focusModeLocked', 'Finish your sprint to access this') : t('ide.worldinfo', 'World & History')}
            onClick={() => { if (!focusMode?.active) setMainView(mainView === 'worldinfo' ? 'editor' : 'worldinfo') }}
            style={{
              color: focusMode?.active ? 'var(--text-tertiary)' : mainView === 'worldinfo' ? 'var(--accent-amber)' : 'inherit',
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              padding: '0 12px',
              border: !focusMode?.active && mainView === 'worldinfo' ? '1px solid var(--accent-amber)' : 'none',
              borderRadius: 0,
              opacity: focusMode?.active ? 0.4 : 1,
              cursor: focusMode?.active ? 'not-allowed' : 'pointer'
            }}
          >
            <Icons.Globe />
            <span style={{ fontSize: 11, fontFamily: 'var(--font-mono)', textTransform: 'uppercase', letterSpacing: '0.1em' }}>
              {mainView === 'worldinfo' ? t('ide.backToWriting', 'Back to writing') : t('ide.worldinfo', 'World & History')}
            </span>
          </button>
          <button
            className="ide-header-btn"
            title={focusMode?.active ? t('ide.focusModeLocked', 'Finish your sprint to access this') : t('ide.entityManager', 'Entity Manager')}
            onClick={() => { if (!focusMode?.active) setMainView(mainView === 'entities' ? 'editor' : 'entities') }}
            style={{
              color: focusMode?.active ? 'var(--text-tertiary)' : mainView === 'entities' ? 'var(--accent-amber)' : 'inherit',
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              padding: '0 12px',
              border: !focusMode?.active && mainView === 'entities' ? '1px solid var(--accent-amber)' : 'none',
              borderRadius: 0,
              opacity: focusMode?.active ? 0.4 : 1,
              cursor: focusMode?.active ? 'not-allowed' : 'pointer'
            }}
          >
            <Icons.Users />
            <span style={{ fontSize: 11, fontFamily: 'var(--font-mono)', textTransform: 'uppercase', letterSpacing: '0.1em' }}>
              {mainView === 'entities' ? t('ide.backToWriting', 'Back to writing') : t('ide.entityManager', 'Entity Manager')}
            </span>
          </button>
        </div>

        {/* ── RIGHT SIDE BUTTONS ── */}
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', position: 'relative' }}>
          {!focusMode && mainView === 'editor' && (
            <button
              className="ide-header-btn"
              title={t('janitor.toggleTitle', 'Toggle Janitor Panel')}
              onClick={toggleJanitorPanel}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 6,
                padding: '0 12px',
                color: janitorSuggestions.length > 0 ? 'var(--accent-amber)' : 'inherit'
              }}
            >
              <span style={{ fontFamily: 'var(--font-mono)', fontSize: 14 }}>𐲟</span>
              <span style={{ fontSize: 11, fontFamily: 'var(--font-mono)', textTransform: 'uppercase', letterSpacing: '0.1em' }}>
                {t('janitor.title', 'Janitor')}
              </span>
              {janitorSuggestions.length > 0 && (
                <span className="janitor-badge">{janitorSuggestions.length}</span>
              )}
            </button>
          )}
          {!focusMode && mainView === 'editor' && (
            <button
              className="ide-header-btn"
              title={t('history.toggleTitle', 'Toggle History Panel')}
              onClick={toggleHistoryPanel}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 6,
                padding: '0 12px',
                color: !historyCollapsed ? 'var(--accent-amber)' : 'inherit'
              }}
            >
              <span style={{ fontFamily: 'var(--font-mono)', fontSize: 14 }}>◷</span>
              <span style={{ fontSize: 11, fontFamily: 'var(--font-mono)', textTransform: 'uppercase', letterSpacing: '0.1em' }}>
                {t('history.title', 'History')}
              </span>
            </button>
          )}
          {!focusMode && mainView === 'editor' && (reviewsData.reviews.length > 0 || reviewsData.copies.length > 0 || Boolean(pullStatus)) && (
            <button
              className="ide-header-btn"
              title={t('reviews.toggleTitle', 'Toggle Reviews Panel')}
              onClick={() => openReviewsPanel(reviewsCollapsed)}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 6,
                padding: '0 12px',
                color: !reviewsCollapsed ? 'var(--accent-amber)' : 'inherit'
              }}
            >
              <span style={{ fontSize: 11, fontFamily: 'var(--font-mono)', textTransform: 'uppercase', letterSpacing: '0.1em' }}>
                {t('reviews.title', 'Reviews')}
              </span>
              {openReviewNotes > 0 && <span className="janitor-badge">{openReviewNotes}</span>}
            </button>
          )}

          <button
            className="ide-header-btn"
            title={t('ide.optionsMenu', 'Options')}
            onClick={() => setShowHeaderMenu(!showHeaderMenu)}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              padding: '0 12px'
            }}
          >
            <Icons.Menu />
            <span style={{ fontSize: 11, fontFamily: 'var(--font-mono)', textTransform: 'uppercase', letterSpacing: '0.1em' }}>
              {t('ide.optionsMenu', 'Options')}
            </span>
          </button>

          {showHeaderMenu && (
            <>
              <div
                style={{ position: 'fixed', inset: 0, zIndex: 99 }}
                onClick={() => setShowHeaderMenu(false)}
              />
              <div style={{
                position: 'absolute',
                top: '100%',
                right: 0,
                marginTop: '4px',
                background: 'var(--bg-elevated)',
                border: '1px solid var(--border-subtle)',
                borderRadius: '4px',
                padding: '8px 0',
                minWidth: '220px',
                zIndex: 100,
                boxShadow: '0 8px 24px rgba(0,0,0,0.5)',
                display: 'flex',
                flexDirection: 'column'
              }}>
                <button
                  onClick={() => { setShowHeaderMenu(false); setShowExportChooser(true); }}
                  style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '8px 16px', background: 'transparent', border: 'none', color: 'var(--text-primary)', fontFamily: 'var(--font-mono)', fontSize: 12, cursor: 'pointer', textAlign: 'left', width: '100%' }}
                  onMouseEnter={e => e.currentTarget.style.background = 'var(--bg-surface)'}
                  onMouseLeave={e => e.currentTarget.style.background = 'transparent'}
                >
                  <Icons.Download /> {t('ide.export', 'Export Project...')}
                </button>
                <button
                  onClick={() => { setShowHeaderMenu(false); setShowImportModal(true); }}
                  style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '8px 16px', background: 'transparent', border: 'none', color: 'var(--text-primary)', fontFamily: 'var(--font-mono)', fontSize: 12, cursor: 'pointer', textAlign: 'left', width: '100%' }}
                  onMouseEnter={e => e.currentTarget.style.background = 'var(--bg-surface)'}
                  onMouseLeave={e => e.currentTarget.style.background = 'transparent'}
                >
                  <Icons.Upload /> {t('ide.import', 'Import...')}
                </button>
                <div style={{ height: 1, background: 'var(--border-subtle)', margin: '6px 0' }} />
                <button
                  onClick={() => { setShowHeaderMenu(false); setSendReviewMode(platformLoggedIn ? 'online' : 'file'); setShowSendReview(true); }}
                  style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '8px 16px', paddingInlineStart: 42, background: 'transparent', border: 'none', color: 'var(--text-primary)', fontFamily: 'var(--font-mono)', fontSize: 12, cursor: 'pointer', textAlign: 'start', width: '100%' }}
                  onMouseEnter={e => e.currentTarget.style.background = 'var(--bg-surface)'}
                  onMouseLeave={e => e.currentTarget.style.background = 'transparent'}
                >
                  {t('ide.sendForReview', 'Send for review…')}
                </button>
                <button
                  onClick={() => { setShowHeaderMenu(false); handleImportReviews(); }}
                  style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '8px 16px', paddingInlineStart: 42, background: 'transparent', border: 'none', color: 'var(--text-primary)', fontFamily: 'var(--font-mono)', fontSize: 12, cursor: 'pointer', textAlign: 'start', width: '100%' }}
                  onMouseEnter={e => e.currentTarget.style.background = 'var(--bg-surface)'}
                  onMouseLeave={e => e.currentTarget.style.background = 'transparent'}
                >
                  {t('ide.importReviews', 'Import reviews…')}
                </button>
                {platformCanSync && (
                  <button
                    onClick={() => { setShowHeaderMenu(false); handlePullOnlineReviews(); }}
                    style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '8px 16px', paddingInlineStart: 42, background: 'transparent', border: 'none', color: 'var(--text-primary)', fontFamily: 'var(--font-mono)', fontSize: 12, cursor: 'pointer', textAlign: 'start', width: '100%' }}
                    onMouseEnter={e => e.currentTarget.style.background = 'var(--bg-surface)'}
                    onMouseLeave={e => e.currentTarget.style.background = 'transparent'}
                  >
                    {t('ide.pullOnlineReviews', 'Pull online reviews')}
                  </button>
                )}
                <div style={{ height: 1, background: 'var(--border-subtle)', margin: '6px 0' }} />
                <button
                  onClick={() => { setShowHeaderMenu(false); setShowSyncChooser(true); }}
                  style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '8px 16px', background: 'transparent', border: 'none', color: 'var(--text-primary)', fontFamily: 'var(--font-mono)', fontSize: 12, cursor: 'pointer', textAlign: 'left', width: '100%' }}
                  onMouseEnter={e => e.currentTarget.style.background = 'var(--bg-surface)'}
                  onMouseLeave={e => e.currentTarget.style.background = 'transparent'}
                >
                  <Icons.Sync /> {t('ide.sync', 'Sync...')}
                </button>
                <button
                  onClick={() => { setShowHeaderMenu(false); setShowSettings(true); }}
                  style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '8px 16px', background: 'transparent', border: 'none', color: 'var(--text-primary)', fontFamily: 'var(--font-mono)', fontSize: 12, cursor: 'pointer', textAlign: 'left', width: '100%' }}
                  onMouseEnter={e => e.currentTarget.style.background = 'var(--bg-surface)'}
                  onMouseLeave={e => e.currentTarget.style.background = 'transparent'}
                >
                  <Icons.Settings /> {t('ide.settings', 'Project Settings...')}
                </button>

                <div style={{ height: 1, background: 'var(--border-subtle)', margin: '8px 0' }} />

                <button
                  onClick={() => {
                    const next = !showProgressBar;
                    setShowProgressBar(next);
                    localStorage.setItem('fn_showProgressBar', next);
                  }}
                  style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '8px 16px', background: 'transparent', border: 'none', color: 'var(--text-primary)', fontFamily: 'var(--font-mono)', fontSize: 12, cursor: 'pointer', textAlign: 'left', width: '100%' }}
                  onMouseEnter={e => e.currentTarget.style.background = 'var(--bg-surface)'}
                  onMouseLeave={e => e.currentTarget.style.background = 'transparent'}
                >
                  <div style={{ width: 14, display: 'flex', justifyContent: 'center' }}>{showProgressBar && <Icons.Check />}</div>
                  {t('ide.toggleProgressBar', 'Show Progress Bar')}
                </button>

                <button
                  onClick={() => {
                    const next = !showStatusBar;
                    setShowStatusBar(next);
                    localStorage.setItem('fn_showStatusBar', next);
                  }}
                  style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '8px 16px', background: 'transparent', border: 'none', color: 'var(--text-primary)', fontFamily: 'var(--font-mono)', fontSize: 12, cursor: 'pointer', textAlign: 'left', width: '100%' }}
                  onMouseEnter={e => e.currentTarget.style.background = 'var(--bg-surface)'}
                  onMouseLeave={e => e.currentTarget.style.background = 'transparent'}
                >
                  <div style={{ width: 14, display: 'flex', justifyContent: 'center' }}>{showStatusBar && <Icons.Check />}</div>
                  {t('ide.toggleStatusBar', 'Show Status Bar')}
                </button>

                <div style={{ height: 1, background: 'var(--border-subtle)', margin: '8px 0' }} />

                <button
                  onClick={() => { setShowHeaderMenu(false); onCloseProject(); }}
                  style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '8px 16px', background: 'transparent', border: 'none', color: 'var(--accent-red)', fontFamily: 'var(--font-mono)', fontSize: 12, cursor: 'pointer', textAlign: 'left', width: '100%' }}
                  onMouseEnter={e => e.currentTarget.style.background = 'var(--bg-surface)'}
                  onMouseLeave={e => e.currentTarget.style.background = 'transparent'}
                >
                  <Icons.X /> {t('ide.closeProject', 'Close Project...')}
                </button>
              </div>
            </>
          )}
        </div>
      </div>

      {/* ── PROGRESS BAR ───────────────────────────── */}
      {(chapters.length > 0 && showProgressBar) && (
        <div className="progress-bar-container">
          <button
            className="progress-label"
            onClick={() => setMainView(mainView === 'planner' ? 'editor' : 'planner')}
            style={{
              background: 'transparent',
              border: '1px solid var(--border-subtle)',
              padding: '4px 10px',
              cursor: 'pointer',
              color: 'var(--text-secondary)',
              fontFamily: 'var(--font-mono)',
              textTransform: 'uppercase',
              letterSpacing: '1px'
            }}
          >
            {mainView === 'planner' ? t('ide.backToWriting', 'Back to writing') : t('ide.planner', 'Planner')}
          </button>
          <div className="progress-track">
            {chapters.map((ch) => {
              const pct =
                ch.status === 'final'
                  ? 100
                  : ch.target_word_count > 0
                    ? Math.min(100, (ch.word_count / ch.target_word_count) * 100)
                    : 0
              return (
                <div
                  key={ch.id}
                  className={`progress-chapter status-${ch.status} ${activeChapter?.id === ch.id ? 'active' : ''}`}
                  onClick={() => loadChapter(ch)}
                  style={{ cursor: 'pointer' }}
                >
                  <div className="progress-chapter-bg" />
                  <div className="progress-chapter-fill" style={{ width: `${pct}%` }} />
                  <div className="progress-chapter-tooltip">
                    Ch.{ch.chapter_number}: {ch.title}
                    <br />
                    {ch.word_count.toLocaleString()} / {ch.target_word_count.toLocaleString()} —{' '}
                    {ch.status}
                  </div>
                </div>
              )
            })}
          </div>
          <div className="progress-stats">
            <strong>{chapters.reduce((sum, ch) => sum + ch.word_count, 0).toLocaleString()}</strong>
            {' / '}
            {chapters.reduce((sum, ch) => sum + ch.target_word_count, 0).toLocaleString()} {t('ide.words', 'words')}
          </div>
        </div>
      )}

      {/* ── MAIN BODY ──────────────────────────────── */}
      <div className="ide-body">
        {mainView === 'worldinfo' ? (
          <WorldbuildAndHistory
            projectPath={projectPath}
            chapters={chapters}
            entities={entities}
            characters={characters}
            projectConfig={projectConfig}
            onConfigUpdate={onConfigUpdate}
            calConfig={calConfig}
            activeChapterId={activeChapter?.id ?? null}
            boardFocus={boardFocus}
            onSurfaceChange={setWorldinfoSurface}
            onCalendarChanged={() => {
              window.api.getCalendarConfig(projectPath)
                .then(res => setCalConfig(res.config || {}))
                .catch(err => console.error("Failed to refresh calendar config:", err))
            }}
          />
        ) : mainView === 'entities' ? (
          <EntityManager
            projectPath={projectPath}
            chapters={chapters}
            entities={entities}
            characters={characters}
            projectConfig={projectConfig}
            calConfig={calConfig}
            onEntityUpdated={handleEntitiesChanged}
            onConfigUpdate={onConfigUpdate}
            onNavigate={(chapterId, wordOffset) => {
              setMainView('editor')
              handleNavigateToMark({ chapterId, wordOffset })
            }}
          />
        ) : mainView === 'stats' ? (
          <StatsDashboard
            projectPath={projectPath}
            chapters={chapters}
            entities={entities}
            characters={characters}
            projectConfig={projectConfig}
            activeChapter={activeChapter}
            onEntityUpdated={handleEntitiesChanged}
            onConfigUpdate={onConfigUpdate}
          />
        ) : mainView === 'planner' ? (
          <FleshNotePlannerDesktop
            projectPath={projectPath}
            chapters={chapters}
            activeChapter={activeChapter}
            projectConfig={projectConfig}
            onOpenParagraph={handleOpenParagraph}
            onConfigUpdate={onConfigUpdate}
          />
        ) : mainView === 'booksearch' ? (
          <BookSearch
            projectPath={projectPath}
            initialQuery={bookSearchSeed.query}
            initialShowReplace={bookSearchSeed.showReplace}
            initialReplacement={bookSearchSeed.replacement}
            seedKey={bookSearchSeed.key}
            onClose={() => setMainView('editor')}
            onNavigate={handleBookSearchNavigate}
            onBookChanged={handleImportDataChanged}
          />
        ) : (
          <>
            {/* ── LEFT PANEL ──────────────────────────── */}
            <div className={`panel-left ${focusMode ? 'collapsed' : ''}`}>
              <div className="panel-header">
                <div className="panel-header-title">
                  {leftPanelMode === 'chapters' ? (
                    <>
                      <Icons.BookOpen /> {t('ide.chaptersTitle', 'Chapters')}
                    </>
                  ) : leftPanelMode === 'twist' ? (
                    <>
                      <Icons.Layers /> {t('ide.twistInspectorTitle', 'Twist Inspector')}
                    </>
                  ) : (
                    <>
                      <Icons.Layers /> {t('ide.entityInspectorTitle', 'Entity Inspector')}
                    </>
                  )}
                </div>
                {leftPanelMode === 'chapters' ? (
                  <button
                    className="ide-titlebar-btn"
                    onClick={handleCreateChapter}
                    title={t('ide.newChapterBtn', 'New Chapter')}
                    style={{ color: 'var(--accent-amber)' }}
                  >
                    <Icons.Plus />
                  </button>
                ) : (
                  <button
                    className="ide-titlebar-btn"
                    onClick={handleBackToChapters}
                    title={t('ide.backToChaptersBtn', 'Back to chapters')}
                  >
                    <Icons.X />
                  </button>
                )}
              </div>
              <div className="panel-content">
                {leftPanelMode === 'chapters' && (
                  <>
                    {loading ? (
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          height: '100%',
                          color: 'var(--text-tertiary)',
                          fontFamily: 'var(--font-mono)',
                          fontSize: '11px'
                        }}
                      >
                        {t('ide.loadingChapters', 'Loading chapters...')}
                      </div>
                    ) : chapters.length === 0 ? (
                      <div
                        style={{
                          display: 'flex',
                          flexDirection: 'column',
                          alignItems: 'center',
                          justifyContent: 'center',
                          height: '100%',
                          gap: 12,
                          opacity: 0.5
                        }}
                      >
                        <Icons.BookOpen />
                        <div
                          style={{
                            fontFamily: 'var(--font-mono)',
                            fontSize: 11,
                            color: 'var(--text-tertiary)',
                            lineHeight: 1.6,
                            textAlign: 'center'
                          }}
                        >
                          {t('ide.noChaptersYet', 'No chapters yet.')}
                        </div>
                      </div>
                    ) : (
                      chapters.map((ch) => (
                        <div
                          key={ch.id}
                          className={`chapter-list-item ${activeChapter?.id === ch.id ? 'active' : ''}`}
                          onClick={() => loadChapter(ch)}
                          onMouseEnter={() => setHoveredChapterId(ch.id)}
                          onMouseLeave={() => setHoveredChapterId(null)}
                          style={{ position: 'relative' }}
                        >
                          <div className="chapter-num">
                            {String(ch.chapter_number).padStart(2, '0')}
                          </div>
                          <div className="chapter-info">
                            <div className="chapter-title">{ch.title}</div>
                            <div className="chapter-meta">
                              {ch.word_count > 0
                                ? `${ch.word_count.toLocaleString()} / ${ch.target_word_count.toLocaleString()} ${t('ide.words', 'words')}`
                                : '\u2014'}
                            </div>
                          </div>

                          <div
                            className={`chapter-status ${ch.status}`}
                            style={{ visibility: hoveredChapterId === ch.id ? 'hidden' : 'visible' }}
                          >
                            {t(`editor.status${ch.status.charAt(0).toUpperCase() + ch.status.slice(1)}`, ch.status)}
                          </div>

                          {hoveredChapterId === ch.id && (
                            <div
                              style={{
                                display: 'flex',
                                gap: '4px',
                                position: 'absolute',
                                insetInlineEnd: '12px',
                                background: 'var(--bg-elevated)',
                                padding: '2px 4px',
                                borderRadius: '4px',
                                boxShadow: '0 2px 4px rgba(0,0,0,0.5)',
                                zIndex: 10
                              }}
                            >
                              <button
                                title={t('ide.insertAboveBtn', 'Insert Above')}
                                onClick={(e) => {
                                  e.stopPropagation()
                                  handleInsertChapter(ch.id, 'above')
                                }}
                                style={{
                                  background: 'transparent',
                                  border: 'none',
                                  color: 'var(--text-secondary)',
                                  cursor: 'pointer',
                                  padding: '4px'
                                }}
                                onMouseEnter={(e) =>
                                  (e.currentTarget.style.color = 'var(--accent-amber)')
                                }
                                onMouseLeave={(e) =>
                                  (e.currentTarget.style.color = 'var(--text-secondary)')
                                }
                              >
                                <svg
                                  width="12"
                                  height="12"
                                  viewBox="0 0 24 24"
                                  fill="none"
                                  stroke="currentColor"
                                  strokeWidth="2"
                                >
                                  <path d="M12 19V5M5 12l7-7 7 7" />
                                </svg>
                              </button>
                              <button
                                title={t('ide.insertBelowBtn', 'Insert Below')}
                                onClick={(e) => {
                                  e.stopPropagation()
                                  handleInsertChapter(ch.id, 'below')
                                }}
                                style={{
                                  background: 'transparent',
                                  border: 'none',
                                  color: 'var(--text-secondary)',
                                  cursor: 'pointer',
                                  padding: '4px'
                                }}
                                onMouseEnter={(e) =>
                                  (e.currentTarget.style.color = 'var(--accent-amber)')
                                }
                                onMouseLeave={(e) =>
                                  (e.currentTarget.style.color = 'var(--text-secondary)')
                                }
                              >
                                <svg
                                  width="12"
                                  height="12"
                                  viewBox="0 0 24 24"
                                  fill="none"
                                  stroke="currentColor"
                                  strokeWidth="2"
                                >
                                  <path d="M12 5v14M19 12l-7 7-7-7" />
                                </svg>
                              </button>
                              <button
                                title={t('ide.deleteChapterBtn', 'Delete Chapter')}
                                onClick={(e) => {
                                  e.stopPropagation()
                                  setDeletingChapter(ch)
                                }}
                                style={{
                                  background: 'transparent',
                                  border: 'none',
                                  color: 'var(--text-secondary)',
                                  cursor: 'pointer',
                                  padding: '4px'
                                }}
                                onMouseEnter={(e) =>
                                  (e.currentTarget.style.color = 'var(--entity-character)')
                                }
                                onMouseLeave={(e) =>
                                  (e.currentTarget.style.color = 'var(--text-secondary)')
                                }
                              >
                                <svg
                                  width="12"
                                  height="12"
                                  viewBox="0 0 24 24"
                                  fill="none"
                                  stroke="currentColor"
                                  strokeWidth="2"
                                >
                                  <path d="M3 6h18M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M10 11v6M14 11v6" />
                                </svg>
                              </button>
                            </div>
                          )}
                        </div>
                      ))
                    )}
                  </>
                )}
                {leftPanelMode === 'entity' && inspectedEntity && (
                  inspectedEntity.type === 'character' ? (
                    <CharacterInspectorPanel
                      entity={inspectedEntity}
                      characters={characters}
                      activeChapter={{ ...activeChapter, world_time: cursorWorldTime || activeChapter?.world_time }}
                      projectPath={projectPath}
                      projectConfig={projectConfig}
                      calConfig={calConfig}
                      chapters={chapters}
                      onEntityUpdated={handleEntitiesChanged}
                      onReloadCurrentChapter={() => { if (activeChapter) loadChapter(activeChapter) }}
                      onFlushEditorSave={async () => { await janitorActionsRef.current?.flushSave?.() }}
                      initialTab={inspectorInitialTab}
                      onNavigateToMark={handleNavigateToMark}
                      onNavigateToEntity={handleEntityClick}
                      onIconChanged={clearEntityHoverCaches}
                    />
                  ) : inspectedEntity.type === 'location' ? (
                    <LocationInspectorPanel
                      entity={inspectedEntity}
                      entities={entities}
                      characters={characters}
                      activeChapter={{ ...activeChapter, world_time: cursorWorldTime || activeChapter?.world_time }}
                      projectPath={projectPath}
                      projectConfig={projectConfig}
                      calConfig={calConfig}
                      chapters={chapters}
                      onEntityUpdated={handleEntitiesChanged}
                      onReloadCurrentChapter={() => { if (activeChapter) loadChapter(activeChapter) }}
                      onFlushEditorSave={async () => { await janitorActionsRef.current?.flushSave?.() }}
                      initialTab={inspectorInitialTab}
                      onNavigateToMark={handleNavigateToMark}
                      onNavigateToEntity={handleEntityClick}
                      onIconChanged={clearEntityHoverCaches}
                    />
                  ) : inspectedEntity.type === 'quicknote' || inspectedEntity.type === 'quick_note' ? (
                    <QuickNoteInspectorPanel
                      entity={inspectedEntity}
                      projectPath={projectPath}
                      onEntityUpdated={handleEntitiesChanged}
                    />
                  ) : inspectedEntity.type === 'annotation' ? (
                    <AnnotationInspectorPanel
                      entity={inspectedEntity}
                      projectPath={projectPath}
                      onEntityUpdated={handleEntitiesChanged}
                    />
                  ) : inspectedEntity.type === 'group' ? (
                    <GroupInspectorPanel
                      group={inspectedEntity}
                      characters={characters}
                      entities={entities}
                      activeChapter={{ ...activeChapter, world_time: cursorWorldTime || activeChapter?.world_time }}
                      projectPath={projectPath}
                      projectConfig={projectConfig}
                      calConfig={calConfig}
                      chapters={chapters}
                      onEntityUpdated={handleEntitiesChanged}
                      onReloadCurrentChapter={() => { if (activeChapter) loadChapter(activeChapter) }}
                      onFlushEditorSave={async () => { await janitorActionsRef.current?.flushSave?.() }}
                      initialTab={inspectorInitialTab}
                      onNavigateToMark={handleNavigateToMark}
                      onNavigateToEntity={handleEntityClick}
                      onIconChanged={clearEntityHoverCaches}
                    />
                  ) : (
                    <EntityInspectorPanel
                      entity={inspectedEntity}
                      characters={characters}
                      entities={entities}
                      activeChapter={{ ...activeChapter, world_time: cursorWorldTime || activeChapter?.world_time }}
                      projectPath={projectPath}
                      projectConfig={projectConfig}
                      calConfig={calConfig}
                      chapters={chapters}
                      onEntityUpdated={handleEntitiesChanged}
                      onReloadCurrentChapter={() => { if (activeChapter) loadChapter(activeChapter) }}
                      onFlushEditorSave={async () => { await janitorActionsRef.current?.flushSave?.() }}
                      onConfigUpdate={onConfigUpdate}
                      initialTab={inspectorInitialTab}
                      onNavigateToMark={handleNavigateToMark}
                      onIconChanged={clearEntityHoverCaches}
                    />
                  )
                )}
                {leftPanelMode === 'twist' && inspectedTwistId && (
                  <TwistInspectorPanel
                    twistId={inspectedTwistId}
                    projectPath={projectPath}
                    characters={characters}
                    chapters={chapters}
                    onNavigateChapter={(ch) => loadChapter(ch)}
                    onTwistDeleted={async () => {
                      setInspectedTwistId(null)
                      setLeftPanelMode('inspector')
                      // Refresh twist ID list so editor can strip dead links
                      try {
                        const twistsData = await window.api.getTwists(projectPath)
                        setTwistIds((twistsData.twists || []).map(tw => tw.id))
                      } catch (e) { console.error('Failed to refresh twists', e) }
                      // Reload current chapter to reflect stripped markers
                      if (activeChapter) loadChapter(activeChapter)
                    }}
                  />
                )}
              </div>
            </div>

            {/* ── MIDDLE PANEL — EDITOR ────────────────── */}
            {chapters.length === 0 && !loading ? (
              <div className="panel-middle">
                <div
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    justifyContent: 'center',
                    height: '100%',
                    gap: 20
                  }}
                >
                  <Icons.BookOpen />
                  <div
                    style={{
                      fontFamily: 'var(--font-mono)',
                      fontSize: 13,
                      color: 'var(--text-tertiary)',
                      textAlign: 'center',
                      lineHeight: 1.8
                    }}
                  >
                    {t('ide.noChaptersYet', 'No chapters yet.')}
                    <br />
                    {t('ide.createFirstPrompt', 'Create your first chapter to start writing.')}
                  </div>
                  <button
                    onClick={handleCreateChapter}
                    style={{
                      padding: '12px 24px',
                      backgroundColor: 'var(--accent-amber)',
                      color: 'var(--bg-deep)',
                      border: 'none',
                      cursor: 'pointer',
                      fontFamily: 'var(--font-mono)',
                      fontSize: '12px',
                      textTransform: 'uppercase',
                      letterSpacing: '1px',
                      fontWeight: 600
                    }}
                  >
                    {t('ide.createChapter1Btn', '+ Create Chapter 1')}
                  </button>
                </div>
              </div>
            ) : (
              <>
                <Editor
                  chapter={chapterContent}
                  onUpdate={handleEditorUpdate}
                  focusMode={focusMode}
                  onToggleFocus={toggleFocus}
                  characters={characters}
                  entities={entities}
                  twistIds={twistIds}
                  projectPath={projectPath}
                  projectConfig={projectConfig}
                  calConfig={calConfig}
                  chapters={chapters}
                  onChapterMetaUpdate={handleChapterMetaUpdate}
                  onEntityClick={handleEntityClick}
                  onTwistClick={handleTwistClick}
                  onEntitiesChanged={handleEntitiesChanged}
                  onConfigUpdate={onConfigUpdate}
                  scrollToWordOffset={scrollToWordOffset}
                  scrollToCharTarget={scrollToCharTarget}
                  onCharTargetConsumed={clearCharTarget}
                  janitorActionsRef={janitorActionsRef}
                  onJanitorTrigger={focusMode ? null : triggerJanitorAnalysis}
                  pulseRefreshKey={janitorRuns}
                  onEffectiveTimeChange={setCursorWorldTime}
                  onUserEdit={handleEditorUserEdit}
                  onOpenBookSearch={handleOpenBookSearchFromEditor}
                />
                {!focusMode && (
                  <>
                  <JanitorPanel
                    suggestions={janitorSuggestions}
                    isLoading={janitorLoading}
                    isCollapsed={janitorCollapsed}
                    onToggle={toggleJanitorPanel}
                    onDismiss={handleJanitorDismiss}
                    onAccept={handleJanitorAccept}
                    onNavigate={(suggestion) => {
                      janitorActionsRef.current?.navigateToCharOffset(suggestion.char_offset, suggestion.matched_text || '')
                    }}
                    chapterId={activeChapter?.id}
                    projectPath={projectPath}
                    dismissKey={janitorDismissKey}
                    projectConfig={projectConfig}
                    autoFocusSignal={janitorFocusSignal}
                    onReturnFocus={() => janitorActionsRef.current?.focusEditor()}
                    onActivity={() => { janitorPanelActivityRef.current = Date.now() }}
                    hotkeys={ideHotkeys}
                    onLinkAll={handleLinkAll}
                    isLinkAllRunning={linkAllRunning}
                    linkAllNotice={linkAllNotice}
                    onUndoLinkAll={handleUndoLinkAll}
                    onDismissLinkAllNotice={() => setLinkAllNotice(null)}
                  />
                  <HistoryPanel
                    projectPath={projectPath}
                    activeChapter={activeChapter}
                    isCollapsed={historyCollapsed}
                    onToggle={toggleHistoryPanel}
                    onRestored={handleHistoryRestored}
                    onBeforeSnapshot={async () => { try { await janitorActionsRef.current?.flushSave?.() } catch { /* noop */ } }}
                    onBeforeRestore={async () => { try { await janitorActionsRef.current?.pauseRecording?.() } catch { /* noop */ } }}
                    onAfterRestore={() => janitorActionsRef.current?.resumeRecording?.()}
                  />
                  {(reviewsData.reviews.length > 0 || reviewsData.copies.length > 0 || Boolean(pullStatus)) && (
                    <ReviewsPanel
                      data={reviewsData}
                      chapters={chapters}
                      activeChapterId={activeChapter?.id}
                      isCollapsed={reviewsCollapsed}
                      onToggle={() => openReviewsPanel(reviewsCollapsed)}
                      onOpenNote={handleOpenReviewNote}
                      onStatus={handleReviewNoteStatus}
                      onApply={handleApplyReviewSuggestion}
                      canApplyNote={(note) => !!janitorActionsRef.current?.canReplacePassage?.([note.anchor_text, note.quote_text], note.anchor_hint || 0)}
                      onOpenChapter={(ch) => { setMainView('editor'); loadChapter(ch) }}
                      onImport={handleImportReviews}
                      onPullOnline={platformCanSync ? handlePullOnlineReviews : undefined}
                      pullingOnline={pullingOnline}
                      pullStatus={pullStatus}
                      onOpenExternalUrl={(url) => window.api.platformOpenUrl?.(url)}
                      onDeleteReview={handleDeleteReceivedReview}
                      onRevokeCopy={handleRevokeCopy}
                    />
                  )}
                  </>
                )}
              </>
            )}
          </>
        )}
      </div>

      {/* ── STATUS BAR ─────────────────────────────── */}
      {showStatusBar && (
        <div className="status-bar">
          <div className="status-bar-item">
            <span style={{
              opacity: isSaving ? 1 : 0,
              transition: 'opacity 0.3s ease',
              color: 'var(--accent-amber)',
              fontWeight: 'bold'
            }}>
              {t('ide.saving', 'Saving...')}
            </span>
          </div>
          {chapterFileWarning && (
            <div className="status-bar-item" title={t('ide.unsafeFileHint', 'This chapter has an unsafe filename. Its text cannot be read or saved until it is re-synced or renamed.')}>
              <span style={{ color: 'var(--accent-red)', fontWeight: 'bold' }}>
                {t('ide.unsafeFileWarning', '⚠ Unsafe chapter filename — content hidden')}
              </span>
            </div>
          )}
          <div className="status-bar-right">
            <div className="status-bar-item">{t('ide.statusBarFormat', 'Markdown \u00b7 UTF-8')}</div>
          </div>
        </div>
      )}

      {deletingChapter && (
        <div
          className="popup-overlay"
          onClick={() => setDeletingChapter(null)}
          style={{ zIndex: 9999 }}
        >
          <div
            className="popup-panel"
            onClick={(e) => e.stopPropagation()}
            style={{ position: 'relative', width: 400, transform: 'translateY(0)' }}
          >
            <div className="popup-header">
              <span style={{ color: 'var(--entity-character)' }}>
                {t('ide.deleteTitle', 'Delete')} {deletingChapter.title}
              </span>
              <button className="popup-close" onClick={() => setDeletingChapter(null)}>
                &times;
              </button>
            </div>
            <div className="popup-subtitle" style={{ whiteSpace: 'normal', lineHeight: 1.5 }}>
              {t('ide.deletePrompt1', 'Are you sure you want to delete Chapter')} {deletingChapter.chapter_number}? {t('ide.deletePrompt2', 'This will remove its markdown file and shift all subsequent chapters down by one to fill the gap.')}
            </div>

            <div style={{ display: 'flex', gap: 12, marginTop: 24, justifyContent: 'flex-end' }}>
              <button
                onClick={() => setDeletingChapter(null)}
                style={{
                  padding: '8px 16px',
                  background: 'transparent',
                  color: 'var(--text-secondary)',
                  border: '1px solid var(--border-subtle)',
                  cursor: 'pointer',
                  fontFamily: 'var(--font-mono)',
                  fontSize: 12
                }}
              >
                {t('ide.cancel', 'Cancel')}
              </button>
              <button
                onClick={handleDeleteChapterConfirm}
                style={{
                  padding: '8px 16px',
                  background: 'var(--entity-character)',
                  color: 'var(--bg-deep)',
                  border: 'none',
                  cursor: 'pointer',
                  fontFamily: 'var(--font-mono)',
                  fontSize: 12,
                  fontWeight: 'bold'
                }}
              >
                {t('ide.deleteChapterConfirm', 'Delete Chapter')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── WELCOME BACK WRITING PROMPT ───────────── */}
      {showWelcomeBack && (
        <WelcomeBackPrompt
          projectPath={projectPath}
          chapters={chapters}
          characters={characters}
          twistIds={twistIds}
          onClose={() => setShowWelcomeBack(false)}
          onEntitiesChanged={handleEntitiesChanged}
          onChapterModified={(chapterId) => {
            // Reload the active chapter if it matches, so the quicknote link appears
            if (activeChapter?.id === chapterId) {
              const ch = chapters.find(c => c.id === chapterId)
              if (ch) loadChapter(ch)
            }
          }}
        />
      )}

      {/* ── PROJECT SETTINGS MODAL ────────────────── */}
      <ProjectSettingsModal
        isOpen={showSettings}
        onClose={() => setShowSettings(false)}
        projectPath={projectPath}
        onConfigUpdate={onConfigUpdate}
      />

      <ExportModal
        isOpen={showExportModal}
        onClose={() => setShowExportModal(false)}
        projectPath={projectPath}
        projectConfig={projectConfig}
        chapters={chapters}
        entities={entities}
      />

      {reviewImportResults && (
        <ReviewImportSummary results={reviewImportResults} onClose={() => setReviewImportResults(null)} />
      )}

      <SendForReviewModal
        isOpen={showSendReview}
        onClose={() => {
          setShowSendReview(false)
          refreshReviews()
          window.api?.platformGetStatus?.().then((st) => setPlatformLoggedIn(Boolean(st?.logged_in))).catch(() => {})
        }}
        projectPath={projectPath}
        projectConfig={projectConfig}
        chapters={chapters}
        initialMode={sendReviewMode}
      />

      <ExportChooserModal
        isOpen={showExportChooser}
        onClose={() => setShowExportChooser(false)}
        projectPath={projectPath}
        onPickManuscript={() => { setShowExportChooser(false); setShowExportModal(true) }}
        onPickReview={() => { setShowExportChooser(false); setSendReviewMode('file'); setShowSendReview(true) }}
      />

      <ImportModal
        isOpen={showImportModal}
        onClose={() => setShowImportModal(false)}
        projectPath={projectPath}
        projectConfig={projectConfig}
        chapters={chapters}
        entities={entities}
        onDataChanged={handleImportDataChanged}
      />

      <SyncModal
        isOpen={showSyncModal}
        onClose={() => setShowSyncModal(false)}
        projectPath={projectPath}
        onSyncComplete={handleImportDataChanged}
        onBeforeSync={pauseRecordingForSync}
      />

      <RemoteSyncModal
        isOpen={showRemoteSyncModal}
        onClose={() => setShowRemoteSyncModal(false)}
        projectPath={projectPath}
        onSyncComplete={handleImportDataChanged}
        onBeforeSync={pauseRecordingForSync}
      />

      <SyncChooserModal
        isOpen={showSyncChooser}
        onClose={() => setShowSyncChooser(false)}
        onPickLocal={() => { setShowSyncChooser(false); setShowSyncModal(true); }}
        onPickMobile={() => { setShowSyncChooser(false); setShowRemoteSyncModal(true); }}
        onPickCloneSend={() => { setShowSyncChooser(false); setCloneMode('send'); }}
        onPickCloneReceive={() => { setShowSyncChooser(false); setCloneMode('receive'); }}
      />

      <CloneModal
        isOpen={cloneMode !== null}
        mode={cloneMode || 'send'}
        onClose={() => setCloneMode(null)}
        projectPath={projectPath}
        workspacePath={projectPath ? projectPath.replace(/[\\/][^\\/]+[\\/]?$/, '') : ''}
      />

      <LinkAllDisambiguateModal
        isOpen={Boolean(linkAllDisambig)}
        autoCount={linkAllDisambig?.autoLinks?.length || 0}
        items={linkAllDisambig?.ambiguous || []}
        onCancel={() => setLinkAllDisambig(null)}
        onComplete={(chosen) => {
          const pending = linkAllDisambig
          setLinkAllDisambig(null)
          if (!pending || currentChapterIdRef.current !== pending.chapterId) return
          applyLinkAllBatch([...(pending.autoLinks || []), ...(chosen || [])])
        }}
      />
    </>
  )
}
