import { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

export default function BookSearch({
  projectPath,
  initialQuery = '',
  initialShowReplace = false,
  initialReplacement = '',
  seedKey = 0,
  onClose,
  onNavigate,
  onBookChanged
}) {
  const { t } = useTranslation()
  const [query, setQuery] = useState(initialQuery)
  const [replacement, setReplacement] = useState(initialReplacement)
  const [showReplace, setShowReplace] = useState(Boolean(initialShowReplace))
  const [caseSensitive, setCaseSensitive] = useState(false)
  const [preserveCase, setPreserveCase] = useState(false)
  const [results, setResults] = useState([])
  const [searched, setSearched] = useState(false)
  const [searchedQuery, setSearchedQuery] = useState('')
  const [searchedCaseSensitive, setSearchedCaseSensitive] = useState(false)
  const [selectedChapters, setSelectedChapters] = useState(() => new Set())
  const [truncated, setTruncated] = useState(false)
  const [loading, setLoading] = useState(false)
  const [replacing, setReplacing] = useState(false)
  const [undoing, setUndoing] = useState(false)
  const undoKey = `fn_book_undo_${projectPath}`
  const [undoToken, setUndoToken] = useState(null)
  const [undoValidated, setUndoValidated] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [replacedWith, setReplacedWith] = useState({})
  const searchInputRef = useRef(null)
  const requestSeqRef = useRef(0)

  useEffect(() => {
    const stored = localStorage.getItem(undoKey)
    const check = window.api?.bookUndoStatus
    if (!stored || !check) {
      if (stored) localStorage.removeItem(undoKey)
      return
    }
    let cancelled = false
    check({ project_path: projectPath, undo_token: stored })
      .then(res => {
        if (cancelled) return
        if (res?.available) {
          setUndoToken(stored)
          setUndoValidated(true)
        } else {
          localStorage.removeItem(undoKey)
        }
      })
      .catch(() => { if (!cancelled) localStorage.removeItem(undoKey) })
    return () => { cancelled = true }
  }, [undoKey, projectPath])

  const groupedResults = useMemo(() => {
    const groups = []
    for (const result of results) {
      const chKey = String(result.chapter_id)
      let group = groups.find(g => g.chapterKey === chKey)
      if (!group) {
        group = {
          chapterKey: chKey,
          chapterId: result.chapter_id,
          chapterNumber: result.chapter_number,
          chapterTitle: result.chapter_title,
          results: []
        }
        groups.push(group)
      }
      group.results.push(result)
    }
    return groups
  }, [results])

  const selectedResults = useMemo(
    () => results.filter(r => selectedChapters.has(String(r.chapter_id))),
    [results, selectedChapters]
  )

  const selectedChapterCount = useMemo(
    () => groupedResults.filter(g => selectedChapters.has(g.chapterKey)).length,
    [groupedResults, selectedChapters]
  )

  const allChaptersSelected = groupedResults.length > 0 && selectedChapterCount === groupedResults.length

  const runSearch = async (termOverride, caseOverride) => {
    const term = termOverride ?? query
    const isCase = caseOverride ?? caseSensitive
    if (!term) return
    const seq = ++requestSeqRef.current
    setLoading(true)
    setError('')
    setNotice('')
    try {
      const response = await window.api.bookSearch({
        project_path: projectPath,
        query: term,
        case_sensitive: isCase
      })
      if (seq !== requestSeqRef.current) return
      if (response?.error) throw new Error(response.error)
      const list = response?.results || []
      setResults(list)
      setSelectedChapters(new Set(list.map(r => String(r.chapter_id))))
      setTruncated(Boolean(response?.truncated))
      setReplacedWith({})
      setSearchedQuery(term)
      setSearchedCaseSensitive(isCase)
      setSearched(true)
    } catch (err) {
      if (seq !== requestSeqRef.current) return
      setError(String(err?.message || err))
    } finally {
      if (seq === requestSeqRef.current) setLoading(false)
    }
  }

  // When opened via the Ctrl+F bar's book icon, seed terms and immediately run the search.
  useEffect(() => {
    if (!seedKey) return
    setQuery(initialQuery)
    setShowReplace(Boolean(initialShowReplace))
    setReplacement(initialReplacement)
    if (initialQuery) {
      runSearch(initialQuery, caseSensitive)
    }
    searchInputRef.current?.focus()
  }, [seedKey])

  const refresh = () => {
    setReplacedWith({})
    setNotice('')
    runSearch(searchedQuery, searchedCaseSensitive)
  }

  const toggleChapter = (chapterKey) => {
    setSelectedChapters(prev => {
      const next = new Set(prev)
      if (next.has(chapterKey)) next.delete(chapterKey)
      else next.add(chapterKey)
      return next
    })
  }

  const toggleSelectAll = () => {
    if (allChaptersSelected) {
      setSelectedChapters(new Set())
    } else {
      setSelectedChapters(new Set(groupedResults.map(g => g.chapterKey)))
    }
  }

  const alreadyReplaced = Object.keys(replacedWith).length > 0
  const queryDirty = searched && (query !== searchedQuery || caseSensitive !== searchedCaseSensitive)

  const replaceAll = async () => {
    if (!searched || selectedResults.length === 0 || replacing || alreadyReplaced || queryDirty) return
    setReplacing(true)
    setError('')
    setNotice('')
    try {
      const response = await window.api.bookReplace({
        project_path: projectPath,
        query: searchedQuery,
        replacement,
        case_sensitive: searchedCaseSensitive,
        preserve_case: preserveCase,
        chapter_ids: [...selectedChapters],
        match_ids: selectedResults.map(r => r.id)
      })
      if (response?.error) throw new Error(response.error)
      const applied = response?.applied_replacements || {}
      setReplacedWith(
        Object.fromEntries(
          selectedResults.map(r => [r.id, Object.prototype.hasOwnProperty.call(applied, r.id) ? applied[r.id] : replacement])
        )
      )
      if (response?.undo_token) {
        setUndoToken(response.undo_token)
        setUndoValidated(true)
        localStorage.setItem(undoKey, response.undo_token)
      }
      onBookChanged?.()
    } catch (err) {
      setError(String(err?.message || err))
    } finally {
      setReplacing(false)
    }
  }

  const undoReplaceAll = async () => {
    if (!undoToken || undoing) return
    setUndoing(true)
    setError('')
    setNotice('')
    try {
      const response = await window.api.bookUndo({
        project_path: projectPath,
        undo_token: undoToken
      })
      if (response?.error) throw new Error(response.error)
      setReplacedWith({})
      setUndoToken(null)
      setUndoValidated(false)
      localStorage.removeItem(undoKey)
      if (response?.skipped > 0) {
        setNotice(
          t('bookSearch.undoPartial', 'Undone in {{undone}} chapter(s); {{skipped}} skipped because they were edited since replace.', {
            undone: response.undone,
            skipped: response.skipped
          })
        )
      }
      onBookChanged?.()
    } catch (err) {
      if (String(err?.message || err).includes('Undo is no longer available')) {
        setUndoToken(null)
        setUndoValidated(false)
        localStorage.removeItem(undoKey)
      }
      setError(String(err?.message || err))
    } finally {
      setUndoing(false)
    }
  }

  const handleSearchKeyDown = (e) => {
    if (e.key === 'Enter') {
      e.preventDefault()
      runSearch()
    } else if (e.key === 'Escape') {
      onClose()
    }
  }

  const handleReplaceKeyDown = (e) => {
    if (e.key === 'Enter') {
      e.preventDefault()
      replaceAll()
    } else if (e.key === 'Escape') {
      onClose()
    }
  }

  return (
    <div className="book-search-page">
      <div className="book-search-toolbar">
        <div className="book-search-toolbar-main">
          <div className="book-search-field-group">
            <input
              ref={searchInputRef}
              autoFocus
              type="text"
              className="book-search-input"
              placeholder={t('bookSearch.findPlaceholder', 'Find across book...')}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={handleSearchKeyDown}
            />
            <button
              className="book-search-action book-search-action--primary"
              onClick={() => runSearch()}
              disabled={loading || !query}
              title={t('bookSearch.find', 'Find all (Enter)')}
            >
              {t('bookSearch.find', 'Find all')}
            </button>
          </div>

          <label className="book-search-check">
            <input
              type="checkbox"
              checked={showReplace}
              onChange={(e) => setShowReplace(e.target.checked)}
            />
            <span className="book-search-check-box" aria-hidden="true" />
            <span>{t('bookSearch.replaceToggle', 'Replace')}</span>
          </label>

          {showReplace && (
            <div className="book-search-field-group book-search-replace-group">
              <input
                type="text"
                className="book-search-input"
                placeholder={t('editor.replacePlaceholder', 'Replace...')}
                value={replacement}
                onChange={(e) => setReplacement(e.target.value)}
                onKeyDown={handleReplaceKeyDown}
              />
              <button
                className="book-search-action book-search-action--primary"
                onClick={replaceAll}
                disabled={!searched || selectedResults.length === 0 || replacing || alreadyReplaced || queryDirty}
                title={
                  queryDirty
                    ? t('bookSearch.reSearchFirst', 'Run Find all first to update matches')
                    : t('bookSearch.replaceAll', 'Replace selected matches across book')
                }
              >
                {replacing
                  ? t('bookSearch.replacing', 'Replacing...')
                  : t('bookSearch.replaceBtn', 'Replace')}
              </button>
            </div>
          )}

          <div className="book-search-toolbar-spacer" />

          <div className="book-search-toolbar-right">
            <div className="book-search-count">{searched ? `${results.length}` : '—'}</div>
            {undoToken && undoValidated && (
              <button
                className="book-search-action"
                onClick={undoReplaceAll}
                disabled={undoing}
                title={t('bookSearch.undoReplaceAll', 'Undo the last Replace All across the book')}
              >
                {undoing
                  ? t('bookSearch.undoing', 'Undoing...')
                  : t('bookSearch.undoReplaceAll', 'Undo Last Replace All')}
              </button>
            )}
            <button className="book-search-action" onClick={refresh} disabled={!searched || loading}>
              {loading ? t('bookSearch.searching', 'Searching...') : t('bookSearch.refresh', 'Refresh')}
            </button>
            <button
              className="book-search-close-btn"
              onClick={onClose}
              title={t('editor.closeSearch', 'Close (Esc)')}
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <line x1="18" y1="6" x2="6" y2="18" /><line x1="6" y1="6" x2="18" y2="18" />
              </svg>
            </button>
          </div>
        </div>

        <div className="book-search-toolbar-flags">
          <label className="book-search-check">
            <input
              type="checkbox"
              checked={caseSensitive}
              onChange={(e) => {
                const next = e.target.checked
                setCaseSensitive(next)
                if (searched && query) runSearch(query, next)
              }}
            />
            <span className="book-search-check-box" aria-hidden="true" />
            <span>{t('bookSearch.caseSensitive', 'Case sensitive')}</span>
          </label>

          {showReplace && (
            <div className="book-search-case-mode" role="group" aria-label={t('bookSearch.capitalizationMode', 'Replacement capitalization')}>
              <span className="book-search-flag-label">{t('bookSearch.capitalizationLabel', 'Capitalization:')}</span>
              <button
                type="button"
                className={`book-search-seg-btn${!preserveCase ? ' active' : ''}`}
                onClick={() => setPreserveCase(false)}
                title={t('bookSearch.capOriginalHint', 'Insert replacement exactly as typed')}
              >
                {t('bookSearch.capOriginal', 'Original')}
              </button>
              <button
                type="button"
                className={`book-search-seg-btn${preserveCase ? ' active' : ''}`}
                onClick={() => setPreserveCase(true)}
                title={t('bookSearch.capKeepHint', 'Match capitalization of each occurrence (e.g. Cat → Fox, CAT → FOX)')}
              >
                {t('bookSearch.capKeep', 'Keep capitalization')}
              </button>
            </div>
          )}

          {alreadyReplaced && (
            <span className="book-search-replaced-note">
              {t('bookSearch.replacedNote', 'Replaced in this view — refresh to re-search')}
            </span>
          )}
        </div>
      </div>

      <div className="book-search-results">
        <div className="book-search-results-header">
          <div className="book-search-results-title">
            <span>{t('bookSearch.resultsTitle', 'Search results')}</span>
            {searched && (
              <span className="book-search-count-label">
                {t('bookSearch.resultCount', '{{count}} matches in {{chapters}} chapters', {
                  count: results.length,
                  chapters: groupedResults.length
                })}
              </span>
            )}
            {searched && groupedResults.length > 0 && !allChaptersSelected && (
              <span className="book-search-selected-label">
                {t('bookSearch.selectedCount', '({{selected}} selected in {{chapters}} chapters)', {
                  selected: selectedResults.length,
                  chapters: selectedChapterCount
                })}
              </span>
            )}
            {truncated && (
              <span className="book-search-truncated">
                {t('bookSearch.truncated', 'Showing first {{count}} matches', { count: results.length })}
              </span>
            )}
          </div>

          <div className="book-search-results-actions">
            {searched && groupedResults.length > 0 && (
              <label className="book-search-check">
                <input
                  type="checkbox"
                  checked={allChaptersSelected}
                  onChange={toggleSelectAll}
                />
                <span className="book-search-check-box" aria-hidden="true" />
                <span>{t('bookSearch.selectAllChapters', 'Select all')}</span>
              </label>
            )}
          </div>
        </div>

        {error && <div className="book-search-error">{error}</div>}
        {notice && <div className="book-search-notice">{notice}</div>}

        {!searched ? (
          <div className="book-search-empty">
            {t('bookSearch.initialHint', 'Enter a word or phrase above to search every chapter of this book.')}
          </div>
        ) : loading ? (
          <div className="book-search-empty">{t('bookSearch.searching', 'Searching...')}</div>
        ) : results.length === 0 ? (
          <div className="book-search-empty">{t('bookSearch.noResults', 'No matches found.')}</div>
        ) : (
          <div className="book-search-results-list">
            {groupedResults.map(group => {
              const isChecked = selectedChapters.has(group.chapterKey)
              return (
                <section
                  key={group.chapterId}
                  className={`book-search-group${isChecked ? '' : ' book-search-group--skipped'}`}
                >
                  <div className="book-search-group-header">
                    <span className="book-search-chapter">
                      {t('bookSearch.chapter', 'Chapter {{number}}', { number: group.chapterNumber })}
                    </span>
                    <span className="book-search-chapter-title">{group.chapterTitle}</span>
                    <span className="book-search-count-label">{group.results.length}</span>
                    <label
                      className="book-search-check book-search-chapter-check"
                      title={t('bookSearch.includeChapter', 'Include chapter in Replace')}
                    >
                      <input
                        type="checkbox"
                        checked={isChecked}
                        onChange={() => toggleChapter(group.chapterKey)}
                      />
                      <span className="book-search-check-box" aria-hidden="true" />
                    </label>
                  </div>
                  {group.results.map(result => {
                    const wasReplaced = Object.prototype.hasOwnProperty.call(replacedWith, result.id)
                    return (
                      <button
                        key={result.id}
                        className="book-search-result"
                        title={t('bookSearch.openResult', 'Open in editor')}
                        onClick={() => onNavigate?.({
                          chapterId: result.chapter_id,
                          wordOffset: result.word_offset,
                          charOffset: result.char_offset,
                          match: wasReplaced ? replacedWith[result.id] : result.match
                        })}
                      >
                        <span className="book-search-context">
                          {result.before && <>…{result.before}</>}
                          {wasReplaced ? (
                            <>
                              <s className="book-search-old">{result.match}</s>
                              <span className="book-search-new">{replacedWith[result.id] || '∅'}</span>
                            </>
                          ) : (
                            <mark className="book-search-highlight">{result.match}</mark>
                          )}
                          {result.after && <>{result.after}…</>}
                        </span>
                      </button>
                    )
                  })}
                </section>
              )
            })}
          </div>
        )}
      </div>
    </div>
  )
}
