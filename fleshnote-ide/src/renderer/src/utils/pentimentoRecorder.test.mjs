import test from 'node:test'
import assert from 'node:assert/strict'
import { Schema } from '@tiptap/pm/model'
import { EditorState } from '@tiptap/pm/state'
import PentimentoRecorder, { FOCUS_MIN_MS, FOCUS_MIN_WORDS, flatInfo } from './pentimentoRecorder.js'

function mockApi() {
  const calls = []
  let seq = 1
  return {
    calls,
    pentimentoSessionStart: async (p) => {
      const id = `sess-${seq++}`
      calls.push(['start', id, p])
      return { session_id: id, session_num: seq - 1, previous_session_hash: null }
    },
    pentimentoFlush: async (p) => {
      calls.push(['flush', p.session_id, p.ops.length, p])
      return { status: 'ok', written: p.ops.length }
    },
    pentimentoSessionEnd: async (p) => {
      calls.push(['end', p.session_id, p])
      return { status: 'ok', session_hash: 'aa'.repeat(32) }
    },
  }
}

test('short Focus Mode peek (<50 words & <5 min) drops focus flag and avoids session split', async () => {
  const api = mockApi()
  const rec = new PentimentoRecorder(api)
  rec._recovered = true

  await rec.start('/proj', '1', true)
  // Simulate pre-focus normal session already started on backend
  rec.s.sessionId = 'sess-pre'
  rec.s.buffer.push({ timestamp: '2026-11-18T10:00:00Z', op_type: 'insert', para_index: 0, char_offset: 0, length: 5, text_content: 'Hello', duration_ms: 100, source: 'human', seq: 0 })

  rec.enterFocus({
    mode: 'zen',
    goal: 400,
    startWordCount: 10,
    startTime: Date.now(),
    preFocusHtml: '<p>Hello</p>',
  })
  // Type 12 words in Focus Mode
  rec.s.buffer.push({ timestamp: '2026-11-18T10:00:10Z', op_type: 'insert', para_index: 0, char_offset: 5, length: 12, text_content: ' test words!', duration_ms: 200, source: 'human', seq: 1 })
  assert.equal(rec.updateFocusProgress(12), false)

  const wasPureFocus = await rec.exitFocus({ completed: false, wordsWritten: 12 })
  assert.equal(wasPureFocus, false)
  assert.equal(rec.s.sessionId, 'sess-pre')
  assert.equal(rec.s.focus, null)
  assert.equal(rec.s.focusHold, null)
  assert.equal(rec.s.buffer.length, 2)
  assert.equal(api.calls.filter(c => c[0] === 'start').length, 0)
  assert.equal(api.calls.filter(c => c[0] === 'end').length, 0)
  rec.stop()
})

test('Focus Mode >=50 words splits pre-focus session with preFocusHtml and seals pure Focus session on completion', async () => {
  const api = mockApi()
  const rec = new PentimentoRecorder(api)
  rec._recovered = true

  await rec.start('/proj', '1', true)
  rec.s.sessionId = 'sess-pre'
  rec.s.buffer.push({ timestamp: '2026-11-18T10:00:00Z', op_type: 'insert', para_index: 0, char_offset: 0, length: 5, text_content: 'Intro', duration_ms: 100, source: 'human', seq: 0 })

  rec.enterFocus({
    mode: 'zen',
    goal: 400,
    startWordCount: 1,
    startTime: Date.now(),
    preFocusHtml: '<p>Intro</p>',
  })
  rec.s.buffer.push({ timestamp: '2026-11-18T10:01:00Z', op_type: 'insert', para_index: 0, char_offset: 5, length: 20, text_content: ' focus burst here...', duration_ms: 300, source: 'human', seq: 1 })

  // Cross 50 words threshold -> promotes cleanly
  const promoted = rec.updateFocusProgress(FOCUS_MIN_WORDS)
  assert.equal(promoted, true)
  assert.equal(rec.s.focus?.mode, 'zen')
  assert.equal(rec.s.focus?.category, 'rewarding')
  assert.equal(rec.s.focus?.goal, 400)
  await rec.s.flushChain

  // Finish Focus Mode successfully
  const sealedFocus = await rec.exitFocus({ completed: true, wordsWritten: 400 })
  assert.equal(sealedFocus, true)

  const preEnd = api.calls.find(c => c[0] === 'end' && c[1] === 'sess-pre')
  assert.equal(preEnd[2].snapshot_html, '<p>Intro</p>')
  const focusStart = api.calls.find(c => c[0] === 'start' && c[2].focus_mode === 'zen')
  assert.ok(focusStart)
  assert.equal(focusStart[2].focus_category, 'rewarding')
  const focusEnd = api.calls.find(c => c[0] === 'end' && c[1] === focusStart[1])
  assert.equal(focusEnd[2].focus_completed, true)
  assert.equal(focusEnd[2].focus_mode, 'zen')
  // Afterwards recorder is back on a lazy normal session
  assert.equal(rec.s.focus, null)
  assert.equal(rec.s.sessionId, null)
  rec.stop()
})

test('Focus Mode >=5 minutes promotes even with fewer than 50 words', async () => {
  const api = mockApi()
  const rec = new PentimentoRecorder(api)
  rec._recovered = true
  try {
    await rec.start('/proj', '1', true)
    rec.enterFocus({
      mode: 'kamikaze',
      goal: 150,
      startWordCount: 0,
      startTime: Date.now() - FOCUS_MIN_MS - 1000,
      preFocusHtml: '<p></p>',
    })
    // 5+ minutes with 0 edits must NOT spawn an empty backend session
    assert.equal(rec.updateFocusProgress(0), false)
    assert.equal(api.calls.filter(c => c[0] === 'start').length, 0)

    // Once at least one edit lands in focus mode, 5+ minutes promotes cleanly
    rec.s.buffer.push({ timestamp: '2026-11-18T10:06:00Z', op_type: 'insert', para_index: 0, char_offset: 0, length: 5, text_content: 'Hello', duration_ms: 100, source: 'human', seq: 0 })
    assert.equal(rec.updateFocusProgress(18), true)
    await rec.s.starting
    await rec.s.flushChain
    const startCall = api.calls.find(c => c[0] === 'start')
    assert.ok(startCall)
    assert.equal(startCall[2].focus_mode, 'kamikaze')
    assert.equal(startCall[2].focus_category, 'punishing')
  } finally {
    await rec.stop()
  }
})

// Minimal fake ProseMirror Doc / Transaction matching ProseMirror block offsets
// (each block takes 1 open token + text + 1 close token, so block i content starts at sum + 1).
function makeFakeDoc(paragraphs) {
  const nodes = paragraphs.map((text) => ({
    textBetween: (from, to) => text.slice(from, to),
    content: { size: text.length },
  }))
  const blockStarts = []
  let acc = 0
  for (const p of paragraphs) {
    blockStarts.push(acc)
    acc += p.length + 2
  }
  return {
    content: { size: acc },
    childCount: nodes.length,
    child: (i) => nodes[i],
    forEach: (fn) => nodes.forEach((n, idx) => fn(n, idx)),
    resolve: (pos) => {
      for (let i = 0; i < paragraphs.length; i++) {
        const bStart = blockStarts[i]
        const contentStart = bStart + 1
        const contentEnd = contentStart + paragraphs[i].length
        if (pos <= contentEnd + 1 || i === paragraphs.length - 1) {
          if (pos === bStart) return { depth: 0, index: () => i, start: () => bStart }
          return { depth: 1, index: () => i, start: () => contentStart }
        }
      }
      return { depth: 0, index: () => 0, start: () => 0 }
    },
  }
}

function makeFakeTx(beforeParas, afterParas, { from = 0, meta = {} } = {}) {
  const before = makeFakeDoc(beforeParas)
  const doc = makeFakeDoc(afterParas)
  return {
    docChanged: true,
    before,
    doc,
    docs: [before],
    steps: [{ from }],
    getMeta: (k) => meta[k],
  }
}

test('Kamikaze deletion immediately promotes held Focus session even below word/time threshold', async () => {
  const api = mockApi()
  const rec = new PentimentoRecorder(api)
  rec._recovered = true
  try {
    await rec.start('/proj', '1', true)
    rec.s.sessionId = 'sess-pre'
    rec.s.buffer.push({ timestamp: '2026-11-18T10:00:00Z', op_type: 'insert', para_index: 0, char_offset: 0, length: 5, text_content: 'Hello', duration_ms: 100, source: 'human', seq: 0 })

    rec.enterFocus({
      mode: 'kamikaze',
      goal: 150,
      startWordCount: 1,
      startTime: Date.now(),
      preFocusHtml: '<p>Hello</p>',
    })

    // Simulate a stale human key hint within 500ms — Kamikaze meta must override to 'machine'.
    rec.hint('text')
    const tx = makeFakeTx(['Hello world'], ['Hello'], { from: 6, meta: { fleshnoteKamikaze: true } })
    rec.onTransaction(tx)

    assert.equal(rec.s.focus?.mode, 'kamikaze')
    assert.equal(rec.s.focusHold, null)
    await rec.s.starting
    await rec.s.flushChain

    const preEnd = api.calls.find(c => c[0] === 'end' && c[1] === 'sess-pre')
    assert.equal(preEnd[2].snapshot_html, '<p>Hello</p>')

    const kamiFlush = api.calls.find(c => c[0] === 'flush' && c[1] !== 'sess-pre')
    assert.ok(kamiFlush)
    const ops = kamiFlush[3].ops
    const delOp = ops.find(o => o.op_type === 'delete')
    assert.ok(delOp)
    assert.equal(delOp.source, 'machine')
    assert.equal(delOp.text_content, ' world')
  } finally {
    await rec.stop()
  }
})

test('inserting or deleting a paragraph above shifts wpmSamples block indices (respecting focusHold floor)', async () => {
  const api = mockApi()
  const rec = new PentimentoRecorder(api)
  rec._recovered = true
  try {
    await rec.start('/proj', '1', true)
    // Pre-focus sample in block 0
    rec.s.wpmSamples.push([0, 0, 80])

    rec.enterFocus({
      mode: 'normal',
      startWordCount: 1,
      startTime: Date.now(),
      preFocusHtml: '<p>Pre</p>',
    })

    // Sample recorded in focus block 1 (index 1 in wpmSamples)
    rec.s.wpmSamples.push([1, 0, 95], [1, 1, 105])

    // Insert empty paragraph above block 1 (at start of block 1: PM pos 6)
    const txIns = makeFakeTx(['Pre', 'Focus words'], ['Pre', '', 'Focus words'], { from: 6 })
    rec.onTransaction(txIns)

    // Pre-focus sample [0, 0, 80] stays at 0; focus samples shift 1 -> 2
    assert.deepEqual(rec.s.wpmSamples, [[0, 0, 80], [2, 0, 95], [2, 1, 105]])

    // Delete that empty paragraph again (PM pos 6)
    const txDel = makeFakeTx(['Pre', '', 'Focus words'], ['Pre', 'Focus words'], { from: 6 })
    rec.onTransaction(txDel)
    assert.deepEqual(rec.s.wpmSamples, [[0, 0, 80], [1, 0, 95], [1, 1, 105]])
  } finally {
    await rec.stop()
  }
})

test('synthetic NBSP -> space normalization swap does not overwrite previous word WPM with 300', async () => {
  const api = mockApi()
  const rec = new PentimentoRecorder(api)
  rec._recovered = true
  try {
    await rec.start('/proj', '1', true)
    // Simulate typing "Okay " where ProseMirror inserted trailing NBSP and sampled word 0 at ~75 WPM
    rec.s.wpmSamples.push([0, 0, 75])
    rec.s.wpmT = Date.now() - 400
    rec.s.wpmChars = 0

    // Chrome/ProseMirror swaps trailing \u00a0 -> ' s' as user types 's' of the next word
    rec.hint('text')
    const txSwap = makeFakeTx(['Okay\u00a0'], ['Okay s'], { from: 5 })
    rec.onTransaction(txSwap)

    // No extra [0, 0, 300] sample should be pushed for the already-finished word 'Okay'
    assert.deepEqual(rec.s.wpmSamples, [[0, 0, 75]])
    assert.equal(rec.s.wpmChars, 1) // just 's'
  } finally {
    await rec.stop()
  }
})

const testSchema = new Schema({
  nodes: {
    doc: { content: 'block+' },
    paragraph: { content: 'inline*', group: 'block' },
    text: { group: 'inline' },
  },
  marks: { strong: {} },
})
const testPara = (t) => testSchema.nodes.paragraph.create(null, t ? testSchema.text(t) : null)

test('mark-only transactions do not start a session or emit pause ops', async () => {
  let startCalls = 0
  const api = {
    pentimentoSessionStart: async () => {
      startCalls++
      return { session_id: 's-1', previous_session_hash: null }
    },
    pentimentoFlush: async () => ({ status: 'ok' }),
    pentimentoSessionEnd: async () => ({ status: 'ok' }),
  }

  const realNow = Date.now
  let clock = Date.parse('2026-12-12T10:00:00Z')
  Date.now = () => clock
  const rec = new PentimentoRecorder(api)
  rec._recovered = true
  try {
    await rec.start('/proj', 'ch-1', true)

    let state = EditorState.create({ schema: testSchema, doc: testSchema.nodes.doc.create(null, [testPara('Hello world')]) })
    const tr1 = state.tr.addMark(1, 6, testSchema.marks.strong.create())
    state = state.apply(tr1)
    rec.onTransaction(tr1)

    clock += 5000
    const tr2 = state.tr.removeMark(1, 6, testSchema.marks.strong.create())
    state = state.apply(tr2)
    rec.onTransaction(tr2)

    assert.equal(startCalls, 0)
    assert.equal(rec.s.sessionId, null)
    assert.equal(rec.s.buffer.length, 0)
    assert.equal(rec.s.lastEventTime, 0)

    clock += 5000
    rec.hint('text')
    const tr3 = state.tr.insertText('!', 12)
    state = state.apply(tr3)
    rec.onTransaction(tr3)

    await rec.s.starting
    assert.equal(startCalls, 1)
    assert.equal(rec.s.sessionId, 's-1')
    assert.equal(rec.s.buffer.some((op) => op.op_type === 'pause'), false)
    assert.equal(rec.s.pending?.text, '!')
    assert.equal(flatInfo(state.doc).flat, 'Hello world!')
  } finally {
    await rec.stop()
    Date.now = realNow
  }
})

test('rolling head anchor seeds previous_hash from previous_session_hash on session 2+', async () => {
  const prevSessionHash = 'a'.repeat(64)
  const anchorCalls = []
  const api = {
    pentimentoSessionStart: async () => ({
      session_id: 's-2',
      previous_session_hash: prevSessionHash,
    }),
    pentimentoFlush: async () => ({ status: 'ok' }),
    pentimentoSessionEnd: async () => ({ status: 'ok' }),
    pentimentoAnchorHead: async (payload) => {
      anchorCalls.push(payload)
      return { status: 'ok' }
    },
  }

  const realNow = Date.now
  let clock = Date.parse('2026-12-12T10:00:00Z')
  Date.now = () => clock
  const rec = new PentimentoRecorder(api)
  rec._recovered = true
  try {
    await rec.start('/proj', 'ch-1', true)

    let state = EditorState.create({ schema: testSchema, doc: testSchema.nodes.doc.create(null, [testPara('Hello')]) })
    rec.hint('text')
    const tr1 = state.tr.insertText(' there', 6)
    state = state.apply(tr1)
    rec.onTransaction(tr1)

    await rec.s.starting
    await rec._flush(rec.s, { force: true })
    await rec.s.headChain

    clock += 11 * 60 * 1000
    await rec._maybeAnchorHead(rec.s)

    assert.equal(anchorCalls.length, 1)
    assert.equal(anchorCalls[0].previous_hash, prevSessionHash)
    const head1 = anchorCalls[0].rolling_head
    assert.match(head1, /^[0-9a-f]{64}$/)

    rec.hint('text')
    const tr2 = state.tr.insertText('!', 12)
    state = state.apply(tr2)
    rec.onTransaction(tr2)
    await rec._flush(rec.s, { force: true })
    await rec.s.headChain

    clock += 11 * 60 * 1000
    await rec._maybeAnchorHead(rec.s)

    assert.equal(anchorCalls.length, 2)
    assert.equal(anchorCalls[1].previous_hash, head1)
  } finally {
    await rec.stop()
    Date.now = realNow
  }
})
