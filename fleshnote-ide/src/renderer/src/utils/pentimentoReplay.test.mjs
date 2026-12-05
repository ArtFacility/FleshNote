import test from 'node:test'
import assert from 'node:assert/strict'
import { diffParagraphs, inlineChange, cleanProseWithBlocks } from './proseDiff.js'
import {
  applyEdits,
  buildWpmCadence,
  buildTransitionWpmKeys,
  formatReplaySnapshotLabel,
  applyKamikazeReplay,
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
