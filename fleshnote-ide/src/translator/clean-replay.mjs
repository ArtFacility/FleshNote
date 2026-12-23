/* eslint-disable @typescript-eslint/explicit-function-return-type -- plain JavaScript, no types to declare */
// node src/translator/clean-replay.mjs <downloaded replay.json>
//
// Cleans a recording (see backend.ts) and writes it to src/translator/replay.json. The build is
// public, so nothing of the recording machine may stay in it:
// - the backend's folder (api/web/info's root) becomes /translator in every path, in requests and
//   answers alike, so the replay still matches what the app asks;
// - the phone pairing answer loses its token, key and addresses;
// - device names become "translator".
import fs from 'node:fs'
import path from 'node:path'

const [input] = process.argv.slice(2)
if (!input) {
  console.error('usage: node src/translator/clean-replay.mjs <replay.json>')
  process.exit(1)
}
const entries = JSON.parse(fs.readFileSync(input, 'utf8'))
const info = entries.find((e) => e.path === 'api/web/info')
if (!info?.response?.root) {
  console.error('no api/web/info answer in the recording: record from the project picker on')
  process.exit(1)
}
const root = info.response.root.replace(/[\\/]+$/, '')
const variants = [root, root.replace(/\\/g, '/'), root.replace(/\//g, '\\')]
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const rootRe = new RegExp(variants.map(esc).join('|'), 'gi')

const device = (entries.find((e) => e.response?.current_device)?.response || {}).current_device

function clean(v) {
  if (typeof v === 'string') {
    let s = v
    if (rootRe.test(s)) {
      rootRe.lastIndex = 0
      s = s.replace(rootRe, '/translator').replace(/\\/g, '/')
    }
    rootRe.lastIndex = 0
    if (device && s === device) s = 'translator'
    return s
  }
  if (Array.isArray(v)) return v.map(clean)
  if (v && typeof v === 'object')
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [clean(k), clean(x)]))
  return v
}

const SECRET = { token: 'translator', key: '0'.repeat(64), hosts: ['192.0.2.1'] }
const out = entries.map((e) => {
  const c = clean(e)
  if (c.path.startsWith('api/project/remote-sync')) {
    for (const where of [c.body, c.response]) {
      if (!where || typeof where !== 'object') continue
      for (const k of Object.keys(SECRET)) if (k in where) where[k] = SECRET[k]
    }
  }
  return c
})

const text = JSON.stringify(out)
const left = variants.filter((v) =>
  text.toLowerCase().includes(v.toLowerCase().replace(/\\/g, '\\\\'))
)
if (left.length) {
  console.error('the recording folder is still in the output:', left)
  process.exit(1)
}
const dest = path.join(import.meta.dirname, 'replay.json')
fs.writeFileSync(dest, text + '\n')
console.log(`${out.length} answers → ${dest}`)
