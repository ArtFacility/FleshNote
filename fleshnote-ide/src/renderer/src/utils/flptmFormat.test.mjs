import test from 'node:test'
import assert from 'node:assert/strict'
import { gzipSync } from 'node:zlib'
import { createHash } from 'node:crypto'
import {
  FLPTM_MAGIC,
  isFlptmBytes,
  decodeFlptm,
  applyFlptmDelta,
  reconstructFlptmFrames,
  unpackWpmTrace,
  verifyFlptmPayload,
  buildFlptmReplaySteps,
} from './flptmFormat.js'
import { applyEdits } from './pentimentoReplay.js'

function encodeTestFlptm(obj) {
  const gz = gzipSync(Buffer.from(JSON.stringify(obj), 'utf-8'))
  return Buffer.concat([Buffer.from(FLPTM_MAGIC), gz])
}

test('decodeFlptm decodes FLPTM\\x01 + gzip payloads and raw gzip fallback', async () => {
  const sample = {
    v: 1,
    mode: 'replay',
    redacted: false,
    chapters: [{ id: '1', num: 1, title: 'Ch 1', sessions: [], frames: [{ k: 'live', p: -1, b: ['Hello'] }] }],
  }
  const blob = encodeTestFlptm(sample)
  assert.equal(isFlptmBytes(blob), true)

  const decoded = await decodeFlptm(blob)
  assert.equal(decoded.v, 1)
  assert.equal(decoded.chapters[0].title, 'Ch 1')

  // Raw gzip fallback
  const rawGz = gzipSync(Buffer.from(JSON.stringify(sample), 'utf-8'))
  const decodedGz = await decodeFlptm(rawGz.buffer.slice(rawGz.byteOffset, rawGz.byteOffset + rawGz.byteLength))
  assert.equal(decodedGz.chapters[0].frames[0].b[0], 'Hello')
})

test('decodeFlptm rejects invalid magic and unsupported versions', async () => {
  assert.equal(isFlptmBytes(new Uint8Array([1, 2, 3, 4])), false)
  await assert.rejects(() => decodeFlptm(new Uint8Array([1, 2, 3, 4])), /invalid header/i)

  const badVer = encodeTestFlptm({ v: 99, chapters: [] })
  await assert.rejects(() => decodeFlptm(badVer), /unsupported \.flptm format version/i)
})

test('reconstructFlptmFrames expands delta frames accurately across branches and splices', () => {
  const chapter = {
    frames: [
      { k: 'session', p: -1, s: 's0', b: ['Line one.', 'Line two.', 'Line three.'] },
      { k: 'session', p: 0, s: 's0', d: [['=', 1], ['~', 5, 1, 'updated'], ['-', 1], ['+', 'Brand new line.']] },
      { k: 'live', p: 1, d: [['=', 2], ['+', 'Tail.']] },
    ],
  }
  const expanded = reconstructFlptmFrames(chapter)
  assert.deepEqual(expanded[0].paras, ['Line one.', 'Line two.', 'Line three.'])
  assert.deepEqual(expanded[1].paras, ['Line one.', 'Line updated.', 'Brand new line.'])
  assert.deepEqual(expanded[2].paras, ['Line one.', 'Line updated.', 'Tail.'])
})

test('applyFlptmDelta rejects unknown delta opcodes', () => {
  assert.throws(() => applyFlptmDelta(['a'], [['?', 0]]), /unknown \.flptm delta op/i)
})

test('unpackWpmTrace restores [para, word, wpm] triples from delta-packed arrays', () => {
  const packed = [0, 0, 72, 0, 1, 80, 0, 3, 65, 2, 0, 95, 0, 1, 102]
  assert.deepEqual(unpackWpmTrace(packed), [
    [0, 0, 72],
    [0, 1, 80],
    [0, 4, 65],
    [2, 0, 95],
    [2, 1, 102],
  ])
  assert.deepEqual(unpackWpmTrace([]), [])
})

test('verifyFlptmPayload verifies SHA-256 chains across ms-delta and raw ISO timestamps and detects tamper', async () => {
  const ts1 = '2026-12-01T10:00:00.125Z'
  const ts2 = '2026-12-01T10:00:01.125Z'
  const ts3 = '2026-12-01T11:00:00Z'

  const fp1 = `insert|0|0|5|Hello|${ts1}`
  const fp2 = `insert|0|5|6| world|${ts2}`
  const h1 = createHash('sha256').update('' + fp1 + fp2).digest('hex')

  const fp3 = `delete|0|5|6| world|${ts3}`
  const h2 = createHash('sha256').update(h1 + fp3).digest('hex')

  const payload = {
    v: 1,
    mode: 'verifiable',
    redacted: false,
    chapters: [{
      id: '1',
      num: 1,
      title: 'Ch 1',
      sessions: [
        { id: 's0', n: 1, dev: 'd0', t0: ts1, h: h1, ph: null },
        { id: 's1', n: 2, dev: 'd0', t0: ts3, h: h2, ph: h1 },
      ],
      frames: [{ k: 'live', p: -1, b: ['Hello'] }],
      proof: {
        ops: {
          s0: {
            t0_ms: Date.parse(ts1),
            rows: [
              [0, 0, 0, 0, 5, 'Hello', 500, 0],
              [1000, 0, 0, 5, 6, ' world', 400, 0],
            ],
          },
          s1: {
            t0_ms: null,
            rows: [[ts3, 1, 0, 5, 6, ' world', 0, 2]],
          },
        },
        receipts: [{ s: 's0', status: 'anchored' }, { s: 's1', status: 'pending' }],
      },
    }],
  }

  const okReport = await verifyFlptmPayload(payload)
  assert.equal(okReport.ok, true)
  assert.equal(okReport.verifiable, true)
  assert.equal(okReport.verifiedSessions, 2)
  assert.equal(okReport.totalSealedSessions, 2)
  assert.equal(okReport.anchoredReceipts, 1)
  assert.deepEqual(okReport.issues, [])

  // Tamper one op text -> fails
  payload.chapters[0].proof.ops.s0.rows[0][5] = 'Hacked'
  const badReport = await verifyFlptmPayload(payload)
  assert.equal(badReport.ok, false)
  assert.equal(badReport.issues.length, 1)
})

test('buildFlptmReplaySteps compiles WPM pacing, Kamikaze bursts, restore, and find/replace cleanly', () => {
  const payload = {
    v: 1,
    mode: 'replay',
    redacted: false,
    devices: { d0: { kind: 'desktop', ordinal: 1 } },
    chapters: [{
      id: '1',
      num: 1,
      title: 'Ch 1',
      sessions: [
        // Block 1 ('typed words') at 120 WPM -> 100ms per char
        { id: 's0', n: 1, dev: 'd0', t0: '2026-12-01T10:00:00Z', w: [1, 0, 120, 0, 1, 120], src: { 1: [11, 0, 0] } },
        // Kamikaze session with machine-eaten words
        { id: 's1', n: 2, dev: 'd0', t0: '2026-12-01T10:10:00Z', fm: 'kamikaze', fc: 'punishing', fg: 200, ok: true, kb: [[2, 'eaten words']], kd: 2 },
        // Restore
        { id: 's2', n: 3, dev: 'd0', t0: '2026-12-01T10:20:00Z', ev: { kind: 'restore', from_time: '2026-12-01T10:00:00Z' } },
        // Find & replace
        { id: 's3', n: 4, dev: 'd0', t0: '2026-12-01T10:30:00Z', ev: { kind: 'find_replace', query: 'typed', replacement: 'written', count: 1 } },
      ],
      frames: [
        { k: 'session', p: -1, s: 's0', dev: 'd0', b: ['a', 'b', ''] },
        { k: 'session', p: 0, s: 's0', dev: 'd0', m: { b: [0, 0, 1], w: [0, 1, 0] }, d: [['=', 2], ['-', 1], ['+', 'typed words']] },
        { k: 'session', p: 1, s: 's1', dev: 'd0', d: [['=', 3]] },
        { k: 'restore', p: 1, s: 's2', dev: 'd0', d: [['=', 3]] },
        { k: 'find_replace', p: 3, s: 's3', dev: 'd0', d: [['=', 2], ['~', 0, 6, 'written']] },
      ],
    }],
  }

  const { steps } = buildFlptmReplaySteps(payload, 0)
  assert.ok(steps.length > 0)

  // Verify WPM delay of 100ms (12000 / 120) was attached to 'typed words' edit
  const addStep = steps.find(st => st.type === 'edit' && st.kind === 'add')
  assert.ok(addStep)
  assert.equal(addStep.edits[0].delay, 100)

  // Verify Kamikaze explosions were generated
  const kamiStep = steps.find(st => st.type === 'edit' && st.edits?.some(e => e.type === 'kamikaze_del'))
  assert.ok(kamiStep)
  assert.deepEqual(kamiStep.edits.filter(e => e.type === 'kamikaze_del').map(e => e.word), ['words', 'eaten'])

  // Verify Find & Replace glow steps exist
  assert.equal(steps.filter(st => st.type === 'find_replace_glow').length, 2)

  // Simulate executing all steps from Frame 0 to end -> must match final frame
  let paras = []
  for (const st of steps) {
    if (st.type === 'set' || st.type === 'find_replace_glow') {
      paras = [...st.paras]
    } else if (st.type === 'edit') {
      if (st.kind === 'add') paras.splice(st.index, 0, applyEdits('', st.edits))
      else if (st.kind === 'mod') paras[st.index] = applyEdits(paras[st.index] || '', st.edits)
      else if (st.kind === 'del') paras.splice(st.index, 1)
    }
  }
  assert.deepEqual(paras, ['a', 'b', 'written words'])
})

test('buildFlptmReplaySteps applies paste_banner and paste_ins from pf line ranges and preserves end prose', () => {
  const payload = {
    v: 1,
    mode: 'censored',
    redacted: true,
    devices: { d0: { kind: 'desktop', ordinal: 1 } },
    chapters: [{
      id: '1',
      num: 1,
      title: 'Ch 1',
      sessions: [
        { id: 's0', n: 1, dev: 'd0', t0: '2026-12-01T10:00:00Z', pd: 6, src: { 0: [6, 0, 0], 1: [0, 32, 0] } },
      ],
      frames: [
        { k: 'session', p: -1, s: 's0', dev: 'd0', b: [''] },
        { k: 'manual', p: 0, s: 's0', dev: 'd0', pf: [[1, 2]], d: [['-', 1], ['+', 'Intro:'], ['+', 'First pasted line'], ['+', 'Second pasted line']] },
      ],
    }],
  }
  const { steps } = buildFlptmReplaySteps(payload, 0)
  const sessStep = steps.find(st => st.type === 'session' && st.pastedWords > 0)
  assert.ok(sessStep)
  assert.equal(sessStep.pastedWords, 6)

  const editSteps = steps.filter(st => st.type === 'edit')
  const pasteStep1 = editSteps.find(st => st.index === 1 && st.kind === 'add')
  const pasteStep2 = editSteps.find(st => st.index === 2 && st.kind === 'add')
  assert.ok(pasteStep1.edits.some(e => e.type === 'paste_banner'))
  assert.ok(pasteStep1.edits.some(e => e.type === 'paste_ins'))
  assert.deepEqual(pasteStep1._tally, { h: 0, p: 17, m: 0 })
  assert.ok(pasteStep2.edits.some(e => e.type === 'paste_ins'))

  let paras = []
  for (const st of steps) {
    if (st.type === 'set' || st.type === 'find_replace_glow') paras = [...st.paras]
    else if (st.type === 'edit') {
      if (st.kind === 'add') paras.splice(st.index, 0, applyEdits('', st.edits))
      else if (st.kind === 'mod') paras[st.index] = applyEdits(paras[st.index] || '', st.edits)
      else if (st.kind === 'del') paras.splice(st.index, 1)
    }
  }
  assert.deepEqual(paras, ['Intro:', 'First pasted line', 'Second pasted line'])
})

test('verifyFlptmPayload verifies censored_verifiable receipts_only payloads and detects receipt tamper', async () => {
  const h1 = createHash('sha256').update('session-1').digest('hex')
  const h2 = createHash('sha256').update('session-2').digest('hex')
  const payload = {
    v: 1,
    mode: 'censored_verifiable',
    redacted: true,
    chapters: [{
      id: '1',
      num: 1,
      title: 'Ch 1',
      sessions: [
        { id: 's0', n: 1, dev: 'd0', t0: '2026-12-01T10:00:00Z', h: h1, ph: null },
        { id: 's1', n: 2, dev: 'd0', t0: '2026-12-01T11:00:00Z', h: h2, ph: h1 },
      ],
      frames: [{ k: 'live', p: -1, b: ['Final line'] }],
      proof: {
        kind: 'receipts_only',
        receipts: [{ s: 's1', hash: h2, prev: h1, status: 'anchored' }],
      },
    }],
  }

  const ok = await verifyFlptmPayload(payload)
  assert.equal(ok.ok, true)
  assert.equal(ok.verifiable, true)
  assert.equal(ok.proofKind, 'receipts_only')
  assert.equal(ok.verifiedSessions, 2)
  assert.equal(ok.anchoredReceipts, 1)
  assert.deepEqual(ok.issues, [])

  payload.chapters[0].proof.receipts[0].hash = 'f'.repeat(64)
  const bad = await verifyFlptmPayload(payload)
  assert.equal(bad.ok, false)
  assert.equal(bad.issues.length, 1)
})

test('buildFlptmReplaySteps places kb burst with char_offset mid-paragraph before continued typing', () => {
  const payload = {
    v: 1,
    mode: 'replay',
    redacted: false,
    devices: { d0: { kind: 'desktop', ordinal: 1 } },
    chapters: [{
      id: '1',
      num: 1,
      title: 'Ch 1',
      sessions: [
        {
          id: 's0',
          n: 1,
          dev: 'd0',
          t0: '2026-12-01T10:00:00Z',
          fm: 'kamikaze',
          fc: 'punishing',
          fg: 50,
          ok: true,
          kb: [[0, 'doomed words', 6]],
          kd: 2,
        },
      ],
      frames: [
        { k: 'session', p: -1, s: 's0', dev: 'd0', b: [''] },
        { k: 'session', p: 0, s: 's0', dev: 'd0', d: [['-', 1], ['+', 'Hello bright world.']] },
      ],
    }],
  }

  const { steps } = buildFlptmReplaySteps(payload, 0)
  const editStep = steps.find(st => st.type === 'edit' && st.edits?.some(e => e.type === 'kamikaze_warn'))
  assert.ok(editStep)
  const warnIdx = editStep.edits.findIndex(e => e.type === 'kamikaze_warn')
  const brightIdx = editStep.edits.findIndex(e => e.type === 'ins' && !e._transient && e.pos === 6 && e.ch === 'b')
  assert.ok(warnIdx > 0 && brightIdx > warnIdx, 'kb offset 6 burst should play before typing "bright world."')

  let paras = []
  for (const st of steps) {
    if (st.type === 'set' || st.type === 'find_replace_glow') paras = [...st.paras]
    else if (st.type === 'edit') {
      if (st.kind === 'add') paras.splice(st.index, 0, applyEdits('', st.edits))
      else if (st.kind === 'mod') paras[st.index] = applyEdits(paras[st.index] || '', st.edits)
      else if (st.kind === 'del') paras.splice(st.index, 1)
    }
  }
  assert.deepEqual(paras, ['Hello bright world.'])
})

test('buildFlptmReplaySteps groups mid frames under one session header and replays in-session deletions', () => {
  for (const mode of ['replay', 'censored']) {
    const midWord = mode === 'censored' ? '\u{10C80}\u{10C81}\u{10C82}\u{10C83}' : 'dark'
    const payload = {
      v: 1,
      mode,
      redacted: mode === 'censored',
      devices: { d0: { kind: 'desktop', ordinal: 1 } },
      chapters: [{
        id: '1',
        num: 1,
        title: 'Ch 1',
        sessions: [{ id: 's0', n: 1, dev: 'd0', t0: '2026-12-01T10:00:00Z' }],
        frames: [
          { k: 'session', p: -1, s: 's0', dev: 'd0', b: [''] },
          { k: 'mid', p: 0, s: 's0', dev: 'd0', d: [['-', 1], ['+', `She opened the ${midWord} door.`]] },
          { k: 'session', p: 1, s: 's0', dev: 'd0', d: [['~', 15, 6, 'bright']] },
        ],
      }],
    }

    const { steps } = buildFlptmReplaySteps(payload, 0)
    const sessHeaders = steps.filter(st => st.type === 'session')
    assert.deepEqual(sessHeaders.map(s => s.label), ['Session 1 — start', 'Session 1'])
    const delEdits = steps.flatMap(st => st.edits || []).filter(e => e.type === 'del')
    assert.ok(delEdits.length >= midWord.length, 'mid frame transition must animate deleting scrapped word')

    let paras = []
    for (const st of steps) {
      if (st.type === 'set' || st.type === 'find_replace_glow') paras = [...st.paras]
      else if (st.type === 'edit') {
        if (st.kind === 'add') paras.splice(st.index, 0, applyEdits('', st.edits))
        else if (st.kind === 'mod') paras[st.index] = applyEdits(paras[st.index] || '', st.edits)
        else if (st.kind === 'del') paras.splice(st.index, 1)
      }
    }
    assert.deepEqual(paras, ['She opened the bright door.'])
  }
})
