import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  parsePlatformLink,
  isRemoteNewer,
  matchChaptersToRemote,
  findSimilarProofs,
} from './platformSync.js'

describe('parsePlatformLink', () => {
  it('returns empty structure for null, empty, or malformed input', () => {
    assert.deepEqual(parsePlatformLink(null), { work_id: '', entries: {} })
    assert.deepEqual(parsePlatformLink(''), { work_id: '', entries: {} })
    assert.deepEqual(parsePlatformLink('{not json'), { work_id: '', entries: {} })
    assert.deepEqual(parsePlatformLink([]), { work_id: '', entries: {} })
  })

  it('parses direct object and JSON string with legacy string entries', () => {
    const rawObj = {
      work_id: 42,
      entries: {
        '1': 'e_123',
        '2': { entry_id: 'e_456', synced_at: '2026-12-10T10:00:00Z', title: 'Chapter 2' },
        '3': { entry_id: '', synced_at: null, title: 'Broken' },
      },
    }
    const expected = {
      work_id: '42',
      entries: {
        '1': { entry_id: 'e_123', synced_at: null, title: '' },
        '2': { entry_id: 'e_456', synced_at: '2026-12-10T10:00:00Z', title: 'Chapter 2' },
      },
    }
    assert.deepEqual(parsePlatformLink(rawObj), expected)
    assert.deepEqual(parsePlatformLink(JSON.stringify(rawObj)), expected)
  })

  it('unwraps { status, config: { platform_link } } wrapper', () => {
    const wrapped = {
      status: 'ok',
      config: {
        platform_link: JSON.stringify({
          work_id: 'w_9',
          entries: {
            '7': { entry_id: 'e_7', synced_at: '2026-12-12T08:00:00Z', title: 'Prologue' },
          },
        }),
      },
    }
    assert.deepEqual(parsePlatformLink(wrapped), {
      work_id: 'w_9',
      entries: {
        '7': { entry_id: 'e_7', synced_at: '2026-12-12T08:00:00Z', title: 'Prologue' },
      },
    })
  })
})

describe('isRemoteNewer', () => {
  it('returns false for missing or invalid timestamps', () => {
    assert.equal(isRemoteNewer(null, '2026-12-10T10:00:00Z'), false)
    assert.equal(isRemoteNewer('2026-12-10T10:00:00Z', null), false)
    assert.equal(isRemoteNewer('not-a-date', '2026-12-10T10:00:00Z'), false)
    assert.equal(isRemoteNewer('', ''), false)
  })

  it('applies 2-second clock skew tolerance', () => {
    assert.equal(isRemoteNewer('2026-12-10T10:00:00.000Z', '2026-12-10T10:00:00.000Z'), false)
    assert.equal(isRemoteNewer('2026-12-10T10:00:02.000Z', '2026-12-10T10:00:00.000Z'), false)
    assert.equal(isRemoteNewer('2026-12-10T10:00:01.500Z', '2026-12-10T10:00:00.000Z'), false)
    assert.equal(isRemoteNewer('2026-12-10T10:00:02.001Z', '2026-12-10T10:00:00.000Z'), true)
    assert.equal(isRemoteNewer('2026-12-10T09:59:50.000Z', '2026-12-10T10:00:00.000Z'), false)
  })
})

describe('matchChaptersToRemote', () => {
  const savedLink = {
    work_id: 'w_1',
    entries: {
      '1': { entry_id: 'e_1', synced_at: '2026-12-10T10:00:00Z', title: 'One' },
      '2': { entry_id: 'e_2', synced_at: '2026-12-10T10:00:00Z', title: 'Two' },
    },
  }

  const remoteEntries = [
    { id: 'e_1', title: 'One', section: 'main', words: 400, state: 'draft', updated_at: '2026-12-10T10:00:01Z' },
    { id: 'e_2', title: 'Two', section: 'main', words: 550, state: 'draft', updated_at: '2026-12-10T10:05:00Z' },
    { id: 'e_3', title: 'Three', section: 'main', words: 0, state: 'draft', updated_at: '2026-12-10T10:00:00Z' },
    { id: 'e_4_notes', title: 'Four', section: 'notes', words: 0, state: 'draft', updated_at: '2026-12-10T10:00:00Z' },
    { id: 'e_4_main', title: '  four ', section: 'main', words: 320, state: 'draft', updated_at: '2026-12-10T10:00:00Z' },
    { id: 'e_5', title: 'Five', section: 'main', words: 0, state: 'published', updated_at: '2026-12-10T10:00:00Z' },
  ]

  it('classifies linked, conflict, title_match (empty vs non-empty), and new chapters', () => {
    const localChapters = [
      { id: 1, chapter_number: 1, title: 'One' },
      { id: 2, chapter_number: 2, title: 'Two' },
      { id: 3, chapter_number: 3, title: 'Three' },
      { id: 4, chapter_number: 4, title: 'Four' },
      { id: 5, chapter_number: 5, title: 'Five' },
      { id: 6, chapter_number: 6, title: 'Six' },
    ]

    const matches = matchChaptersToRemote(localChapters, remoteEntries, savedLink, 'w_1')
    assert.equal(matches.length, 6)

    assert.equal(matches[0].status, 'linked')
    assert.equal(matches[0].defaultAction, 'update')
    assert.equal(matches[0].remoteEntry.id, 'e_1')

    assert.equal(matches[1].status, 'conflict')
    assert.equal(matches[1].defaultAction, 'skip')
    assert.equal(matches[1].remoteEntry.id, 'e_2')

    assert.equal(matches[2].status, 'title_match')
    assert.equal(matches[2].defaultAction, 'update')
    assert.equal(matches[2].remoteEntry.id, 'e_3')

    assert.equal(matches[3].status, 'title_match')
    assert.equal(matches[3].defaultAction, 'skip')
    assert.equal(matches[3].remoteEntry.id, 'e_4_main')

    assert.equal(matches[4].status, 'title_match')
    assert.equal(matches[4].defaultAction, 'skip')
    assert.equal(matches[4].remoteEntry.id, 'e_5')

    assert.equal(matches[5].status, 'new')
    assert.equal(matches[5].defaultAction, 'create')
    assert.equal(matches[5].remoteEntry, null)
  })

  it('ignores savedLink entries when selectedWorkId differs', () => {
    const localChapters = [{ id: 1, chapter_number: 1, title: 'Brand New' }]
    const matches = matchChaptersToRemote(localChapters, remoteEntries, savedLink, 'w_other')
    assert.equal(matches[0].status, 'new')
    assert.equal(matches[0].defaultAction, 'create')
  })
})

describe('findSimilarProofs', () => {
  const proofs = [
    {
      id: 'p_old',
      title: 'My Novel',
      chapters: [{ key: 'c1', title: 'Chapter 1' }],
      uploaded_at: '2026-12-01T10:00:00Z',
    },
    {
      id: 'p_exact',
      title: 'Different Name',
      chapters: ['Chapter 1', { title: 'Chapter 2' }],
      created_at: '2026-12-12T10:00:00Z',
    },
    {
      id: 'p_title_only',
      title: '  my novel ',
      chapters: ['Prologue'],
      uploaded_at: '2026-12-14T10:00:00Z',
    },
    {
      id: 'p_unrelated',
      title: 'Other Story',
      chapters: ['Prologue'],
      uploaded_at: '2026-12-15T10:00:00Z',
    },
  ]

  it('matches by title or chapter overlap, identifies same_chapters, and sorts newest first', () => {
    const res = findSimilarProofs(proofs, 'My Novel', ['Chapter 1', 'Chapter 2'])
    assert.deepEqual(
      res.map((r) => ({ id: r.proof.id, reason: r.reason, overlapCount: r.overlapCount })),
      [
        { id: 'p_title_only', reason: 'same_project', overlapCount: 0 },
        { id: 'p_exact', reason: 'same_chapters', overlapCount: 2 },
        { id: 'p_old', reason: 'same_project', overlapCount: 1 },
      ]
    )
  })
})
