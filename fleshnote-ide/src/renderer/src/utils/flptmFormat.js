/**
 * Zero-dependency reader & frame reconstructor for .flptm v1 replay files.
 * Uses Web standard DecompressionStream('gzip') so it works across Electron,
 * browsers, and Node 18+ without extra packages.
 */

export const FLPTM_MAGIC = new Uint8Array([0x46, 0x4c, 0x50, 0x54, 0x4d, 0x01]) // "FLPTM\x01"
export const FLPTM_FORMAT_VERSION = 1

function toUint8(input) {
  if (input instanceof Uint8Array) return input
  if (input instanceof ArrayBuffer) return new Uint8Array(input)
  if (ArrayBuffer.isView(input)) {
    return new Uint8Array(input.buffer, input.byteOffset, input.byteLength)
  }
  throw new TypeError('Expected ArrayBuffer or TypedArray for .flptm input')
}

export function hasFlptmMagic(bytes) {
  const u8 = toUint8(bytes)
  if (u8.length < FLPTM_MAGIC.length) return false
  for (let i = 0; i < FLPTM_MAGIC.length; i++) {
    if (u8[i] !== FLPTM_MAGIC[i]) return false
  }
  return true
}

export function isGzipBytes(bytes) {
  const u8 = toUint8(bytes)
  return u8.length >= 2 && u8[0] === 0x1f && u8[1] === 0x8b
}

export function isFlptmBytes(bytes) {
  const u8 = toUint8(bytes)
  return hasFlptmMagic(u8) || isGzipBytes(u8)
}

export async function decodeFlptm(bufferOrUint8) {
  const u8 = toUint8(bufferOrUint8)
  let gz
  if (hasFlptmMagic(u8)) {
    gz = u8.subarray(FLPTM_MAGIC.length)
  } else if (isGzipBytes(u8)) {
    gz = u8
  } else {
    throw new Error('Not a valid .flptm file (invalid header)')
  }

  if (typeof DecompressionStream !== 'function') {
    throw new Error('DecompressionStream is not available in this runtime')
  }

  const stream = new Blob([gz]).stream().pipeThrough(new DecompressionStream('gzip'))
  const jsonText = await new Response(stream).text()
  const data = JSON.parse(jsonText)

  if (!data || typeof data !== 'object' || data.v !== FLPTM_FORMAT_VERSION) {
    throw new Error(`Unsupported .flptm format version: ${data?.v}`)
  }
  if (!Array.isArray(data.chapters)) {
    throw new Error('Malformed .flptm file: missing chapters')
  }
  return data
}

export function applyFlptmDelta(prevParas, delta) {
  const src = Array.isArray(prevParas) ? prevParas : []
  const out = []
  let idx = 0
  for (const e of delta || []) {
    const op = e[0]
    if (op === '=') {
      const n = e[1] | 0
      for (let k = 0; k < n; k++) out.push(src[idx++])
    } else if (op === '-') {
      idx += e[1] | 0
    } else if (op === '+') {
      out.push(e[1])
    } else if (op === '~') {
      const a = src[idx++] || ''
      const p = e[1] | 0
      const s = e[2] | 0
      const mid = e[3] || ''
      const tail = s ? a.slice(a.length - s) : ''
      out.push(a.slice(0, p) + mid + tail)
    } else {
      throw new Error(`Unknown .flptm delta op: ${String(op)}`)
    }
  }
  return out
}

export function reconstructFlptmFrames(chapter) {
  const frames = chapter?.frames || []
  const expanded = []
  for (let i = 0; i < frames.length; i++) {
    const fr = frames[i]
    let paras
    if (Array.isArray(fr.b)) {
      paras = [...fr.b]
    } else {
      const parentIdx = typeof fr.p === 'number' ? fr.p : i - 1
      const base = parentIdx >= 0 && parentIdx < expanded.length ? expanded[parentIdx].paras : []
      paras = applyFlptmDelta(base, fr.d || [])
    }
    expanded.push({
      index: i,
      kind: fr.k || 'session',
      sessionAlias: fr.s || null,
      deviceAlias: fr.dev || null,
      label: fr.l || null,
      parent: typeof fr.p === 'number' ? fr.p : i - 1,
      blocks: fr.m || null,
      paras,
    })
  }
  return expanded
}

export function unpackWpmTrace(packed) {
  if (!Array.isArray(packed) || packed.length < 3) return []
  const out = []
  let prevP = 0
  let prevW = 0
  for (let i = 0; i <= packed.length - 3; i += 3) {
    const dp = packed[i] | 0
    const dw = packed[i + 1] | 0
    const wpm = packed[i + 2] | 0
    const p = prevP + dp
    const w = dp === 0 ? prevW + dw : dw
    out.push([p, w, wpm])
    prevP = p
    prevW = w
  }
  return out
}
