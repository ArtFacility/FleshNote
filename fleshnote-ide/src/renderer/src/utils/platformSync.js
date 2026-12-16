const SKEW_TOLERANCE_MS = 2000

/**
 * Normalize a title for case-insensitive matching.
 * @param {unknown} value
 * @returns {string}
 */
export function normTitle(value) {
  return String(value ?? '').trim().toLowerCase()
}

function normalizeEntryLink(val) {
  if (typeof val === 'string') {
    const id = val.trim()
    return id ? { entry_id: id, synced_at: null, title: '' } : null
  }
  if (val && typeof val === 'object') {
    const id = val.entry_id != null ? String(val.entry_id).trim() : ''
    if (!id) return null
    return {
      entry_id: id,
      synced_at: typeof val.synced_at === 'string' && val.synced_at ? val.synced_at : null,
      title: typeof val.title === 'string' ? val.title : '',
    }
  }
  return null
}

/**
 * Parse project `platform_link` from raw config wrapper, JSON string, or object.
 * @param {unknown} raw
 * @returns {{ work_id: string, entries: Record<string, { entry_id: string, synced_at: string | null, title: string }> }}
 */
export function parsePlatformLink(raw) {
  const empty = { work_id: '', entries: {} }
  if (!raw) return empty

  let candidate = raw
  if (typeof candidate === 'string') {
    try {
      candidate = JSON.parse(candidate)
    } catch {
      return empty
    }
  }

  if (candidate && typeof candidate === 'object' && !Array.isArray(candidate)) {
    if ('config' in candidate && candidate.config && typeof candidate.config === 'object') {
      return parsePlatformLink(candidate.config.platform_link)
    }
    if ('platform_link' in candidate && !('work_id' in candidate) && !('entries' in candidate)) {
      return parsePlatformLink(candidate.platform_link)
    }
  } else {
    return empty
  }

  const workId = candidate.work_id != null && candidate.work_id !== '' ? String(candidate.work_id) : ''
  const rawEntries = candidate.entries && typeof candidate.entries === 'object' && !Array.isArray(candidate.entries)
    ? candidate.entries
    : {}

  const entries = {}
  for (const [localId, val] of Object.entries(rawEntries)) {
    const normalized = normalizeEntryLink(val)
    if (normalized) {
      entries[String(localId)] = normalized
    }
  }

  return { work_id: workId, entries }
}

/**
 * True iff both timestamps are valid and remoteUpdatedAt is more than 2s newer than syncedAt.
 * @param {string | null | undefined} remoteUpdatedAt
 * @param {string | null | undefined} syncedAt
 * @returns {boolean}
 */
export function isRemoteNewer(remoteUpdatedAt, syncedAt) {
  if (typeof remoteUpdatedAt !== 'string' || typeof syncedAt !== 'string') return false
  if (!remoteUpdatedAt.trim() || !syncedAt.trim()) return false
  const remoteMs = Date.parse(remoteUpdatedAt)
  const syncedMs = Date.parse(syncedAt)
  if (!Number.isFinite(remoteMs) || !Number.isFinite(syncedMs)) return false
  return remoteMs - syncedMs > SKEW_TOLERANCE_MS
}

/**
 * Match selected local chapters against remote entries on the selected platform work.
 * @param {Array<Record<string, any>>} localChapters
 * @param {Array<Record<string, any>>} remoteEntries
 * @param {unknown} savedLink
 * @param {string | number | null | undefined} selectedWorkId
 */
export function matchChaptersToRemote(localChapters, remoteEntries, savedLink, selectedWorkId) {
  const parsedLink = parsePlatformLink(savedLink)
  const isSameWork =
    Boolean(parsedLink.work_id) &&
    selectedWorkId != null &&
    selectedWorkId !== '' &&
    String(parsedLink.work_id) === String(selectedWorkId)
  const savedEntries = isSameWork ? parsedLink.entries : {}

  const remoteById = new Map()
  const remoteByTitle = new Map()

  for (const entry of remoteEntries || []) {
    if (!entry || entry.id == null || entry.deleted_at) continue
    remoteById.set(String(entry.id), entry)
    const key = normTitle(entry.title)
    if (!key) continue
    const existing = remoteByTitle.get(key)
    if (!existing || (entry.section === 'main' && existing.section !== 'main')) {
      remoteByTitle.set(key, entry)
    }
  }

  return (localChapters || []).map((ch) => {
    const link = savedEntries[String(ch.id)]
    if (link?.entry_id) {
      const rem = remoteById.get(String(link.entry_id))
      if (rem) {
        if (isRemoteNewer(rem.updated_at, link.synced_at)) {
          return { ch, status: 'conflict', remoteEntry: rem, defaultAction: 'skip' }
        }
        return { ch, status: 'linked', remoteEntry: rem, defaultAction: 'update' }
      }
    }

    const chTitle = ch.title || `Chapter ${ch.chapter_number}`
    const remByTitle = remoteByTitle.get(normTitle(chTitle))
    if (remByTitle) {
      const hasContent = Boolean((remByTitle.words || 0) > 0 || (remByTitle.state && remByTitle.state !== 'draft'))
      return {
        ch,
        status: 'title_match',
        remoteEntry: remByTitle,
        defaultAction: hasContent ? 'skip' : 'update',
      }
    }

    return { ch, status: 'new', remoteEntry: null, defaultAction: 'create' }
  })
}

function getProofTimestamp(proof) {
  const raw = proof?.uploaded_at || proof?.created_at || ''
  if (typeof raw !== 'string' || !raw) return 0
  const ms = Date.parse(raw)
  return Number.isFinite(ms) ? ms : 0
}

/**
 * Find uploaded proofs matching the current project title or selected chapter titles.
 * @param {Array<Record<string, any>>} proofs
 * @param {string} projectTitle
 * @param {string[]} selectedChapterTitles
 */
export function findSimilarProofs(proofs, projectTitle, selectedChapterTitles = []) {
  const normProject = normTitle(projectTitle)
  const selSet = new Set((selectedChapterTitles || []).map(normTitle).filter(Boolean))

  const matches = []
  for (const proof of proofs || []) {
    if (!proof || typeof proof !== 'object') continue
    const proofChapters = Array.isArray(proof.chapters) ? proof.chapters : []
    const proofSet = new Set(
      proofChapters
        .map((c) => normTitle(typeof c === 'string' ? c : (c?.title || c?.key || '')))
        .filter(Boolean)
    )

    let overlapCount = 0
    for (const title of selSet) {
      if (proofSet.has(title)) overlapCount += 1
    }

    const sameTitle = Boolean(normProject && normTitle(proof.title) === normProject)
    if (!sameTitle && overlapCount === 0) continue

    const sameChapters = overlapCount > 0 && overlapCount === selSet.size && overlapCount === proofSet.size
    matches.push({
      proof,
      reason: sameChapters ? 'same_chapters' : 'same_project',
      overlapCount,
    })
  }

  matches.sort((a, b) => getProofTimestamp(b.proof) - getProofTimestamp(a.proof))
  return matches
}
