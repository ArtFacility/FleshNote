import test from 'node:test'
import assert from 'node:assert/strict'
import { diffParagraphs, inlineChange, cleanProseWithBlocks } from './proseDiff.js'
import {
  applyEdits,
  buildWpmCadence,
  buildTransitionWpmKeys,
  buildMidSessionFrames,
  injectSnapshotlessSessions,
  htmlToFlat,
  flatToDisplayWithBlocks,
  formatReplaySnapshotLabel,
  applyKamikazeReplay,
  applyPasteReplay,
  collectInstantPasteBatch,
  applyPasteBatchToParas,
  deriveSrcTallies,
  insCharFinalPositions,
  replayParents,
  resolveFrameSessionId,
} from './pentimentoReplay.js'

test('card_cd96a5bed68f: WPM cadence aligns after lists and <br> line breaks', () => {
  const beforeHtml = '<ul><li><p>a</p></li><li><p>b</p></li></ul><p></p>'
  const targetHtml = '<ul><li><p>a</p></li><li><p>b</p></li></ul><p>typed words</p>'
  const before = cleanProseWithBlocks(beforeHtml)
  const target = cleanProseWithBlocks(targetHtml)

  const chunks = diffParagraphs(before.text, target.text)
  const txSteps = []
  const nextParas = []
  let idx = 0
  for (const ch of chunks) {
    if (ch.type === 'same') { nextParas.push(ch.text); idx++ }
    else if (ch.type === 'add') {
      const { edits, addedText } = inlineChange('', ch.text)
      txSteps.push({ type: 'edit', kind: 'add', index: idx, edits, _added: addedText })
      nextParas.push(ch.text); idx++
    }
  }

  const { insRefs, insKeys } = buildTransitionWpmKeys(targetHtml, txSteps, nextParas)
  const cadence = buildWpmCadence([[1, 0, 120], [1, 1, 120]], insKeys, insRefs.length)
  assert.ok(cadence, 'expected non-null WPM cadence after list')
  assert.ok(cadence.every(d => d === 100), `expected 100ms delays at 120 WPM, got ${cadence}`)
})

test('WPM cadence aligns across <br> line breaks inside a paragraph', () => {
  const beforeHtml = '<p>First line</p>'
  const targetHtml = '<p>First line<br>second line</p><p>next block</p>'
  const before = cleanProseWithBlocks(beforeHtml)
  const target = cleanProseWithBlocks(targetHtml)

  const chunks = diffParagraphs(before.text, target.text)
  const txSteps = []
  const nextParas = []
  let idx = 0
  for (const ch of chunks) {
    if (ch.type === 'same') { nextParas.push(ch.text); idx++ }
    else if (ch.type === 'add') {
      const { edits, addedText } = inlineChange('', ch.text)
      txSteps.push({ type: 'edit', kind: 'add', index: idx, edits, _added: addedText })
      nextParas.push(ch.text); idx++
    }
  }

  const { insRefs, insKeys } = buildTransitionWpmKeys(targetHtml, txSteps, nextParas)
  // Block 0 has words 0,1 ('First','line'), then 2,3 ('second','line'); block 1 has 0,1 ('next','block')
  const cadence = buildWpmCadence([[0, 2, 100], [0, 3, 100], [1, 0, 60], [1, 1, 60]], insKeys, insRefs.length)
  assert.ok(cadence)
  assert.equal(cadence[0], 120) // 'second' -> 12000/100
  assert.equal(cadence[cadence.length - 1], 200) // 'block' -> 12000/60
})

test('formatReplaySnapshotLabel uses human-readable labels for safety and special snapshots', () => {
  assert.equal(formatReplaySnapshotLabel({ kind: 'pre_restore' }, 1, false), 'Before restore')
  assert.equal(formatReplaySnapshotLabel({ kind: 'pre_replace' }, 2, false), 'Before find & replace')
  assert.equal(formatReplaySnapshotLabel({ kind: 'pre_link' }, 3, false), 'Before names were linked')
  assert.equal(formatReplaySnapshotLabel({ kind: 'manual', label: 'Draft 1' }, 4, false), 'Pinned · Draft 1')
  assert.equal(formatReplaySnapshotLabel({ kind: 'manual' }, 5, false), 'Pinned')
  assert.equal(formatReplaySnapshotLabel({ kind: 'sync' }, 6, false), 'From another device')
  assert.equal(formatReplaySnapshotLabel({ isMerge: true }, 7, false), 'Copies merged')
  assert.equal(formatReplaySnapshotLabel({ isLive: true }, 8, false), 'Final state')
  assert.equal(formatReplaySnapshotLabel({ session_num: 3 }, 9, true), 'Session 3 — start')
  assert.equal(formatReplaySnapshotLabel({ session_num: 3 }, 9, false), 'Session 3')
})

test('applyKamikazeReplay Case A: net deletions become kamikaze_del word explosions RTL and match end prose', () => {
  const before = 'The quick brown fox'
  const after = 'The'
  const { edits, addedText, removedText } = inlineChange(before, after)
  const txSteps = [{ type: 'edit', kind: 'mod', index: 0, edits, deletedWords: 3, _added: addedText, _before: before }]
  const ops = [
    { op_type: 'delete', source: 'machine', para_index: 0, text_content: ' quick brown fox' },
  ]
  const { steps, kamikazeDeletedWords } = applyKamikazeReplay(txSteps, ops, [before], [0])
  assert.equal(kamikazeDeletedWords, 3)
  const stepEdits = steps[0].edits
  assert.equal(stepEdits[0].type, 'kamikaze_warn')
  const kDels = stepEdits.filter(e => e.type === 'kamikaze_del')
  assert.deepEqual(kDels.map(e => e.word), ['fox', 'brown', 'quick'])
  assert.equal(applyEdits(before, stepEdits), after)
})

test('applyKamikazeReplay Case B: mid-session Kamikaze wipe + retype injects balanced explosion burst and keeps WPM keys clean', () => {
  const before = 'Start'
  const after = 'Start plus new text'
  const { edits, addedText } = inlineChange(before, after)
  const txSteps = [{ type: 'edit', kind: 'mod', index: 0, edits, deletedWords: 0, _added: addedText, _before: before }]
  const ops = [
    { op_type: 'insert', source: 'human', para_index: 0, text_content: ' doomed words' },
    { op_type: 'delete', source: 'machine', para_index: 0, text_content: ' doomed words' },
    { op_type: 'insert', source: 'human', para_index: 0, text_content: ' plus new text' },
  ]
  const { steps, kamikazeDeletedWords } = applyKamikazeReplay(txSteps, ops, [before], [0])
  assert.equal(kamikazeDeletedWords, 2)
  const stepEdits = steps[0].edits
  assert.ok(stepEdits.some(e => e.type === 'kamikaze_warn'))
  const kDels = stepEdits.filter(e => e.type === 'kamikaze_del')
  assert.deepEqual(kDels.map(e => e.word), ['words', 'doomed'])
  // Applying all edits (including transient ins + kamikaze_del) reproduces `after` identically.
  assert.equal(applyEdits(before, stepEdits), after)

  // buildTransitionWpmKeys ignores transient inserts so WPM count matches only real inserted chars.
  const { insRefs } = buildTransitionWpmKeys(`<p>${after}</p>`, steps, [after])
  assert.equal(insRefs.length, addedText.length)
})

test('applyKamikazeReplay Case C: human deletions in Kamikaze without machine ops stay normal RTL deletes', () => {
  const before = 'Hello world'
  const after = 'Hello'
  const { edits } = inlineChange(before, after)
  const txSteps = [{ type: 'edit', kind: 'mod', index: 0, edits, deletedWords: 1, _before: before }]
  const ops = [{ op_type: 'delete', source: 'human', para_index: 0, text_content: ' world' }]
  const { steps, kamikazeDeletedWords } = applyKamikazeReplay(txSteps, ops, [before], [0])
  assert.equal(kamikazeDeletedWords, 0)
  assert.ok(steps[0].edits.every(e => e.type === 'del'))
  assert.equal(applyEdits(before, steps[0].edits), after)
})

test('replayParents does not jump past a newer manual pin on the same device and resolveFrameSessionId binds orphaned session', () => {
  const sessions = [
    { id: 's0', session_num: 1, device_id: 'dev1', session_hash: 'h0', previous_session_hash: null },
    { id: 's1', session_num: 2, device_id: 'dev1', session_hash: 'h1', previous_session_hash: 'h0' },
  ]
  const frames = [
    { session_id: 's0', device_id: 'dev1', kind: 'session', prose_hash: 'p0' },
    { session_id: null, device_id: 'dev1', kind: 'manual', prose_hash: 'p1' },
    { session_id: 's1', device_id: 'dev1', kind: 'session', prose_hash: 'p2' },
  ]
  const parents = replayParents(frames, sessions, 'dev1')
  assert.deepEqual(parents, [-1, 0, 1])
  assert.equal(resolveFrameSessionId(frames, parents, 1), 's0')
  assert.equal(resolveFrameSessionId(frames, parents, 2), 's1')
})

test('deriveSrcTallies accumulates on mod instead of overwriting paste provenance', () => {
  const simSteps = [
    { type: 'set', paras: [''] },
    { type: 'edit', kind: 'add', index: 1, edits: [], _tally: { h: 0, p: 200, m: 0 } },
    { type: 'edit', kind: 'mod', index: 1, edits: [], _tally: { h: 12, p: 0, m: 0 } },
  ]
  const tallies = deriveSrcTallies(simSteps, 2)
  assert.deepEqual(tallies[1], { h: 12, p: 200, m: 0 })
})

test('applyPasteReplay converts multi-line paste to paste_banner + paste_ins and separates typed prefix line tally', () => {
  const txSteps = [
    { type: 'edit', kind: 'add', index: 1, edits: [..."i'll just do this:"].map((ch, pos) => ({ type: 'ins', pos, ch })), _tally: { h: 18, p: 80, m: 0 } },
    { type: 'edit', kind: 'add', index: 2, edits: [], _tally: null },
    { type: 'edit', kind: 'add', index: 3, edits: [...'Ethel looked into the closet,'].map((ch, pos) => ({ type: 'ins', pos, ch })), _tally: { h: 18, p: 80, m: 0 } },
    { type: 'edit', kind: 'add', index: 4, edits: [...'into her traveling bag.'].map((ch, pos) => ({ type: 'ins', pos, ch })), _tally: { h: 18, p: 80, m: 0 } },
  ]
  const ops = [
    { op_type: 'insert', source: 'human', text_content: "i'll just do this:" },
    { op_type: 'paste', source: 'paste', text_content: 'Ethel looked into the closet,\ufffcinto her traveling bag.' },
  ]
  const { steps, pastedWords } = applyPasteReplay(txSteps, ops)
  assert.equal(pastedWords, 9)
  // Line 1 stays human typed chars (paste portion stripped from its tally)
  assert.deepEqual(steps[0]._tally, { h: 18, p: 0, m: 0 })
  assert.ok(steps[0].edits.every(e => e.type === 'ins'))
  // Line 3 gets paste_banner + paste_ins and 100% paste tally
  assert.equal(steps[2].edits[0].type, 'paste_banner')
  assert.equal(steps[2].edits[1].type, 'paste_ins')
  assert.deepEqual(steps[2]._tally, { h: 0, p: 29, m: 0 })
  assert.equal(applyEdits('', steps[2].edits), 'Ethel looked into the closet,')
  assert.equal(steps[3].edits[0].type, 'paste_ins')
  assert.equal(applyEdits('', steps[3].edits), 'into her traveling bag.')
})

test('applyPasteReplay detects pasted line edited at both start and end via interior slice', () => {
  const original = 'She walked slowly across the quiet courtyard toward the eastern gate before dusk.'
  const edited = 'Ethel walked slowly across the quiet courtyard toward the eastern gate at midnight.'
  const txSteps = [
    {
      type: 'edit',
      kind: 'add',
      index: 0,
      edits: [...edited].map((ch, pos) => ({ type: 'ins', pos, ch })),
      _tally: { h: 10, p: 80, m: 0 },
    },
  ]
  const ops = [
    { op_type: 'paste', source: 'paste', text_content: original },
  ]
  const { steps, pastedWords } = applyPasteReplay(txSteps, ops)
  assert.ok(pastedWords > 0)
  assert.equal(steps[0].edits[0].type, 'paste_banner')
  assert.equal(steps[0].edits[1].type, 'paste_ins')
  assert.equal(applyEdits('', steps[0].edits), edited)
})

test('collectInstantPasteBatch and applyPasteBatchToParas reveal multi-paragraph paste chunks together', () => {
  const simSteps = [
    { type: 'session', label: 'Session 1' },
    {
      type: 'edit',
      kind: 'add',
      index: 1,
      edits: [
        { type: 'paste_banner', wordCount: 8, delay: 750 },
        { type: 'paste_ins', pos: 0, text: 'First pasted paragraph.', wordCount: 3, delay: 30 },
      ],
    },
    { type: 'edit', kind: 'add', index: 2, edits: [] },
    {
      type: 'edit',
      kind: 'add',
      index: 3,
      edits: [
        { type: 'paste_ins', pos: 0, text: 'Second pasted paragraph.', wordCount: 3, delay: 30 },
      ],
    },
    { type: 'edit', kind: 'add', index: 4, edits: [] },
    {
      type: 'edit',
      kind: 'add',
      index: 5,
      edits: [...'Typed tail'].map((ch, pos) => ({ type: 'ins', pos, ch })),
    },
  ]

  // At k=0 (paste_banner) it should NOT batch yet so the banner holds first
  assert.equal(collectInstantPasteBatch(simSteps, 1, 0), null)

  // At k=1 (paste_ins after paste_banner), batches steps 1..3 (bridges blank line 2, stops before trailing blank 4 + typed 5)
  const batch = collectInstantPasteBatch(simSteps, 1, 1)
  assert.ok(batch)
  assert.equal(batch.endIndex, 4)
  assert.equal(batch.steps.length, 3)

  // Inserting before an existing trailing paragraph preserves exact order
  const { nextParas, caretPara, caretOffset } = applyPasteBatchToParas(['Opening.', 'Closing.'], batch.steps)
  assert.deepEqual(nextParas, ['Opening.', 'First pasted paragraph.', '', 'Second pasted paragraph.', 'Closing.'])
  assert.equal(caretPara, 3)
  assert.equal(caretOffset, 'Second pasted paragraph.'.length)

  // Mixed typed prefix + inline paste_ins returns null (not pure paste)
  const mixedSteps = [
    {
      type: 'edit',
      kind: 'add',
      index: 0,
      edits: [
        { type: 'ins', pos: 0, ch: 'x' },
        { type: 'paste_ins', pos: 1, text: 'pasted chunk', wordCount: 2, delay: 30 },
      ],
    },
  ]
  assert.equal(collectInstantPasteBatch(mixedSteps, 0, 1), null)
})

test('applyKamikazeReplay Case B splices mid-session wipe at recorded char_offset before continued writing', () => {
  const before = ''
  const after = 'The rain fell softly across the silent valley.'
  const { edits, addedText } = inlineChange(before, after)
  const txSteps = [{ type: 'edit', kind: 'add', index: 0, edits, deletedWords: 0, _added: addedText, _before: before }]
  const ops = [
    { op_type: 'insert', source: 'human', para_index: 0, char_offset: 0, text_content: 'The rain fell softly ' },
    { op_type: 'insert', source: 'human', para_index: 0, char_offset: 21, text_content: 'bad wolf' },
    { op_type: 'delete', source: 'machine', para_index: 0, char_offset: 21, text_content: 'bad wolf' },
    { op_type: 'insert', source: 'human', para_index: 0, char_offset: 21, text_content: 'across the silent valley.' },
  ]
  const { steps, kamikazeDeletedWords } = applyKamikazeReplay(txSteps, ops, [before], [0])
  assert.equal(kamikazeDeletedWords, 2)
  const stepEdits = steps[0].edits
  const warnIdx = stepEdits.findIndex(e => e.type === 'kamikaze_warn')
  const acrossIdx = stepEdits.findIndex(e => e.type === 'ins' && !e._transient && e.pos === 21 && e.ch === 'a')
  assert.ok(warnIdx > 0 && acrossIdx > warnIdx, 'Kamikaze burst must occur before subsequent typing at offset 21')
  assert.equal(applyEdits(before, stepEdits), after)

  // All non-transient chars still map to exact final positions in `after`.
  const finals = insCharFinalPositions(before, stepEdits)
  assert.equal(finals.length, after.length)
  assert.deepEqual(finals, Array.from({ length: after.length }, (_, i) => i))
})

test('applyKamikazeReplay coalesces consecutive RTL machine deletes in reading order at earliest offset', () => {
  const before = 'Alpha '
  const after = 'Alpha omega'
  const { edits, addedText } = inlineChange(before, after)
  const txSteps = [{ type: 'edit', kind: 'mod', index: 0, edits, deletedWords: 0, _added: addedText, _before: before }]
  const ops = [
    { op_type: 'insert', source: 'human', para_index: 0, char_offset: 6, text_content: 'first second third' },
    { op_type: 'delete', source: 'machine', para_index: 0, char_offset: 19, text_content: 'third' },
    { op_type: 'delete', source: 'machine', para_index: 0, char_offset: 12, text_content: 'second ' },
    { op_type: 'delete', source: 'machine', para_index: 0, char_offset: 6, text_content: 'first ' },
    { op_type: 'insert', source: 'human', para_index: 0, char_offset: 6, text_content: 'omega' },
  ]
  const { steps } = applyKamikazeReplay(txSteps, ops, [before], [0])
  const stepEdits = steps[0].edits
  const kDels = stepEdits.filter(e => e.type === 'kamikaze_del')
  assert.deepEqual(kDels.map(e => e.word), ['third', 'second', 'first'])
  const warnIdx = stepEdits.findIndex(e => e.type === 'kamikaze_warn')
  const omegaIdx = stepEdits.findIndex(e => e.type === 'ins' && !e._transient && e.ch === 'o')
  assert.ok(warnIdx >= 0 && omegaIdx > warnIdx)
  assert.equal(applyEdits(before, stepEdits), after)
})

test('buildMidSessionFrames reconstructs in-session deletions/rewrites and converges', () => {
  const startHtml = ''
  const endHtml = '<p>He walked into the bright hall.</p>'
  const ops = [
    { op_type: 'insert', para_index: 0, char_offset: 0, length: 23, text_content: 'He walked into the dark' },
    { op_type: 'delete', para_index: 0, char_offset: 19, length: 4, text_content: 'dark' },
    { op_type: 'insert', para_index: 0, char_offset: 19, length: 12, text_content: 'bright hall.' },
  ]
  const startLines = cleanProseWithBlocks(startHtml).lines
  const endLines = cleanProseWithBlocks(endHtml).lines
  const { mids, tailOpStart } = buildMidSessionFrames(startHtml, endHtml, ops, startLines, endLines)
  assert.equal(mids.length, 1)
  assert.deepEqual(mids[0].lines, ['He walked into the dark'])
  assert.equal(mids[0].opStart, 0)
  assert.equal(mids[0].opEnd, 1)
  assert.equal(tailOpStart, 1)
})

test('buildMidSessionFrames emits chronological mid frames on paragraph jumps', () => {
  const lines = Array.from({ length: 8 }, (_, i) => `<p>Para ${i}</p>`).join('')
  const startLines = cleanProseWithBlocks(lines).lines
  const endHtml = lines
    .replace('<p>Para 2</p>', '<p>Para 2 edited</p>')
    .replace('<p>Para 7</p>', '<p>Para 7 first and last</p>')
  const endLines = cleanProseWithBlocks(endHtml).lines
  const ops = [
    { op_type: 'insert', para_index: 7, char_offset: 6, length: 6, text_content: ' first' },
    { op_type: 'insert', para_index: 2, char_offset: 6, length: 7, text_content: ' edited' },
    { op_type: 'insert', para_index: 7, char_offset: 12, length: 9, text_content: ' and last' },
  ]
  const { mids } = buildMidSessionFrames(lines, endHtml, ops, startLines, endLines)
  assert.equal(mids.length, 2)
  assert.equal(mids[0].lines[7], 'Para 7 first')
  assert.equal(mids[0].lines[2], 'Para 2')
  assert.equal(mids[1].lines[2], 'Para 2 edited')
  assert.equal(mids[1].lines[7], 'Para 7 first')
})

test('buildMidSessionFrames skips noisy small backspaces, NBSP swaps, and linear paragraph growth', () => {
  const startHtml = ''
  const endHtml = '<p>Alpha</p><p>Beta</p><p>Gamma</p>'
  const ops = [
    { op_type: 'insert', para_index: 0, char_offset: 0, length: 6, text_content: 'Alhpa\u00a0' },
    { op_type: 'delete', para_index: 0, char_offset: 5, length: 1, text_content: '\u00a0' },
    { op_type: 'insert', para_index: 0, char_offset: 5, length: 1, text_content: ' ' },
    { op_type: 'delete', para_index: 0, char_offset: 2, length: 3, text_content: 'hpa' },
    { op_type: 'delete', para_index: 0, char_offset: 2, length: 1, text_content: '' },
    { op_type: 'insert', para_index: 0, char_offset: 2, length: 3, text_content: 'pha' },
    { op_type: 'delete', para_index: 0, char_offset: 5, length: 1, text_content: ' ' },
    { op_type: 'insert', para_index: 0, char_offset: 5, length: 5, text_content: '\nBeta' },
    { op_type: 'insert', para_index: 1, char_offset: 4, length: 6, text_content: '\nGamma' },
  ]
  const startLines = cleanProseWithBlocks(startHtml).lines
  const endLines = cleanProseWithBlocks(endHtml).lines
  const { mids } = buildMidSessionFrames(startHtml, endHtml, ops, startLines, endLines)
  assert.deepEqual(mids, [])
})

test('buildMidSessionFrames falls back safely on mismatched ops or list HTML', () => {
  const listStart = '<ul><li><p>One</p></li><li><p>Two</p></li></ul>'
  const listLines = cleanProseWithBlocks(listStart).lines
  const listOps = [{ op_type: 'insert', para_index: 0, char_offset: 0, length: 1, text_content: 'X' }]
  assert.deepEqual(buildMidSessionFrames(listStart, listStart, listOps, listLines, listLines).mids, [])

  const badOps = [
    { op_type: 'insert', para_index: 0, char_offset: 0, length: 5, text_content: 'Hello' },
    { op_type: 'delete', para_index: 0, char_offset: 0, length: 5, text_content: 'WRONG' },
  ]
  assert.deepEqual(buildMidSessionFrames('', '<p>Hello</p>', badOps, [''], ['Hello']).mids, [])
})

test('buildMidSessionFrames aligns <br> (\\uFFFC) blocks and downsamples past maxFrames', () => {
  const startHtml = '<p>Line one<br>Line two</p>'
  const endHtml = '<p>Line one<br>Line final</p>'
  const startLines = cleanProseWithBlocks(startHtml).lines
  const endLines = cleanProseWithBlocks(endHtml).lines
  assert.equal(htmlToFlat(startHtml), 'Line one\uFFFCLine two')
  assert.deepEqual(flatToDisplayWithBlocks('Line one\uFFFCLine two').lineToBlock, [0, 0])

  const ops = [
    { op_type: 'insert', para_index: 0, char_offset: 17, length: 7, text_content: ' draft' },
    { op_type: 'delete', para_index: 0, char_offset: 14, length: 9, text_content: 'two draft' },
    { op_type: 'insert', para_index: 0, char_offset: 14, length: 5, text_content: 'final' },
  ]
  const { mids } = buildMidSessionFrames(startHtml, endHtml, ops, startLines, endLines)
  assert.equal(mids.length, 1)
  assert.deepEqual(mids[0].lines, ['Line one', 'Line two draft'])
  assert.deepEqual(mids[0].lineToBlock, [0, 0])

  // Cap downsampling preserves chronological order
  const manyOps = []
  for (let i = 0; i < 8; i++) {
    manyOps.push({ op_type: 'insert', para_index: 0, char_offset: 0, length: 5, text_content: `w${i}__ ` })
    manyOps.push({ op_type: 'delete', para_index: 0, char_offset: 0, length: 5, text_content: `w${i}__ ` })
  }
  const capped = buildMidSessionFrames('', '', manyOps, [''], [''], 3)
  assert.equal(capped.mids.length, 3)
  assert.equal(capped.mids[0].lines[0], 'w0__')
  assert.equal(capped.mids[2].lines[0], 'w5__')
})

test('injectSnapshotlessSessions splices consecutive deduped zero-net-change sealed sessions in chain order', () => {
  const states = [
    { html: '', session_id: 's1', session_num: 1, kind: 'session', device_id: 'd1', prose_hash: 'h0' },
    { html: '<p>Hello world.</p>', session_id: 's1', session_num: 1, kind: 'session', device_id: 'd1', prose_hash: 'h1' },
    { html: '<p>Hello world. End.</p>', session_id: 's4', session_num: 4, kind: 'session', device_id: 'd1', prose_hash: 'h4' },
  ]
  const sessions = [
    { id: 's1', session_num: 1, device_id: 'd1', session_hash: 'H1', previous_session_hash: null },
    { id: 's2', session_num: 2, device_id: 'd1', session_hash: 'H2', previous_session_hash: 'H1' },
    { id: 's3', session_num: 3, device_id: 'd1', session_hash: 'H3', previous_session_hash: 'H2' },
    { id: 's4', session_num: 4, device_id: 'd1', session_hash: 'H4', previous_session_hash: 'H3' },
  ]
  const opsBySession = new Map([
    ['s2', [
      { op_type: 'insert', para_index: 0, char_offset: 12, length: 15, text_content: ' scrapped draft' },
      { op_type: 'delete', para_index: 0, char_offset: 12, length: 15, text_content: ' scrapped draft' },
    ]],
    ['s3', [
      { op_type: 'insert', para_index: 0, char_offset: 12, length: 13, text_content: ' second retry' },
      { op_type: 'delete', para_index: 0, char_offset: 12, length: 13, text_content: ' second retry' },
    ]],
  ])

  const enriched = injectSnapshotlessSessions(states, sessions, opsBySession)
  assert.deepEqual(enriched.map(f => f.session_id), ['s1', 's1', 's2', 's3', 's4'])
  assert.equal(enriched[2].html, '<p>Hello world.</p>')
  assert.equal(enriched[3].html, '<p>Hello world.</p>')
})
