import test from 'node:test'
import assert from 'node:assert/strict'
import { gzipSync } from 'node:zlib'
import {
  FLPTM_MAGIC,
  isFlptmBytes,
  decodeFlptm,
  applyFlptmDelta,
  reconstructFlptmFrames,
  unpackWpmTrace,
} from './flptmFormat.js'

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
