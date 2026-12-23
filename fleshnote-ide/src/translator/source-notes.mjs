/* eslint-disable @typescript-eslint/explicit-function-return-type -- plain JavaScript, no types to declare */
// node src/translator/source-notes.mjs [--dry]
//
// Scans the renderer for t('key') calls and:
// - writes "Used in: `File.jsx`" into each source string's explanation on Weblate, so translators
//   see where a string lives. Explanations someone wrote by hand are left alone: only empty ones
//   and ones this script wrote (starting "Used in:") are changed;
// - lists the keys the code uses that en/translation.json lacks (with the code's default text when
//   it has one) in out/translator-shots/missing-keys.json. Weblate can't offer those to anyone.
//
// Settings as in capture.cjs: WEBLATE_URL, WEBLATE_TOKEN_FILE, WEBLATE_PROJECT, WEBLATE_COMPONENT.
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'

const ROOT = path.resolve(import.meta.dirname, '../..')
const SRC = path.join(ROOT, 'src/renderer/src')
const EN = path.join(SRC, 'locales/en/translation.json')
const OUT = path.join(ROOT, 'out/translator-shots')
const DRY = process.argv.includes('--dry')
const WEBLATE = (process.env.WEBLATE_URL || 'https://contributor.fleshnote.org/').replace(
  /\/?$/,
  '/'
)
const PROJECT = process.env.WEBLATE_PROJECT || 'fleshnote'
const COMPONENT = process.env.WEBLATE_COMPONENT || 'desktop'
const TOKEN_FILE =
  process.env.WEBLATE_TOKEN_FILE || path.join(os.homedir(), '.fleshnote', 'weblate-bot.token')
const MARK = 'Used in:'
const MAX_FILES = 4

// ── The scan ────────────────────────────────────────────────────────────────

function* files(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) {
      if (e.name !== 'locales' && e.name !== 'node_modules') yield* files(p)
    } else if (/\.(jsx?|tsx?)$/.test(e.name)) yield p
  }
}

// t('key'), t("key"), t(`key`) without ${}, i18n.t(...), i18nKey="key"; the default text when the
// second argument is a plain string
const CALL =
  /(?<![\w$.])(?:i18n\.)?t\(\s*(['"`])([\w.-]+)\1\s*(?:,\s*(['"`])((?:\\.|(?!\3)[^\\])*)\3)?/g
const ATTR = /i18nKey=\{?\s*(['"])([\w.-]+)\1/g

const usedIn = new Map() // key → Set of files
const defaults = new Map() // key → default text
for (const file of files(SRC)) {
  const text = fs.readFileSync(file, 'utf8')
  const rel = path.relative(SRC, file).replace(/\\/g, '/')
  for (const re of [CALL, ATTR]) {
    re.lastIndex = 0
    for (let m; (m = re.exec(text));) {
      const key = m[2]
      if (!key.includes('.')) continue // not one of ours (t('x') on some other object)
      if (!usedIn.has(key)) usedIn.set(key, new Set())
      usedIn.get(key).add(rel)
      if (m[4] && !defaults.has(key)) defaults.set(key, m[4].replace(/\\(['"`])/g, '$1'))
    }
  }
}

function flatten(o, prefix = '', out = new Set()) {
  for (const [k, v] of Object.entries(o)) {
    const key = prefix + k
    if (v && typeof v === 'object') flatten(v, key + '.', out)
    else out.add(key.replace(/_(zero|one|two|few|many|other)$/, ''))
  }
  return out
}
const enKeys = flatten(JSON.parse(fs.readFileSync(EN, 'utf8')))

const missing = [...usedIn.keys()]
  .filter((k) => !enKeys.has(k))
  .sort()
  .map((k) => ({ key: k, default: defaults.get(k) ?? null, files: [...usedIn.get(k)].sort() }))
fs.mkdirSync(OUT, { recursive: true })
fs.writeFileSync(path.join(OUT, 'missing-keys.json'), JSON.stringify(missing, null, 1))
const unused = [...enKeys].filter((k) => !usedIn.has(k)).length
console.log(
  `${usedIn.size} keys in the code, ${enKeys.size} in en/translation.json; ` +
    `${missing.length} used but missing from it (${missing.filter((m) => m.default).length} with a default), ` +
    `${unused} in it with no literal t() call (dynamic keys, or unused)`
)
console.log(`missing keys → ${path.join(OUT, 'missing-keys.json')}`)

// ── Weblate ─────────────────────────────────────────────────────────────────

const note = (key) => {
  const list = [...usedIn.get(key)].sort().map((f) => '`' + path.basename(f) + '`')
  const more = list.length > MAX_FILES ? ` and ${list.length - MAX_FILES} more` : ''
  return `${MARK} ${list.slice(0, MAX_FILES).join(', ')}${more}`
}

if (!DRY) {
  const token = fs.readFileSync(TOKEN_FILE, 'utf8').trim()
  const call = async (method, url, body) => {
    const res = await fetch(/^https?:/.test(url) ? url : WEBLATE + url, {
      method,
      headers: {
        Authorization: `Token ${token}`,
        Accept: 'application/json',
        ...(body ? { 'Content-Type': 'application/json' } : {})
      },
      body: body ? JSON.stringify(body) : undefined
    })
    if (!res.ok)
      throw new Error(`${method} ${url}: ${res.status} ${(await res.text()).slice(0, 200)}`)
    return res.json()
  }
  const units = []
  for (let next = `api/translations/${PROJECT}/${COMPONENT}/en/units/?page_size=1000`; next;) {
    const page = await call('GET', next)
    units.push(...page.results)
    next = page.next
  }
  let changed = 0
  let kept = 0
  for (const u of units) {
    if (!usedIn.has(u.context)) continue
    const want = note(u.context)
    const have = u.explanation || ''
    if (have === want) continue
    if (have && !have.startsWith(MARK)) {
      kept++
      continue
    }
    await call('PATCH', `api/units/${u.id}/`, { explanation: want })
    changed++
  }
  console.log(`Weblate: ${changed} notes written, ${kept} hand-written notes left alone`)
}
