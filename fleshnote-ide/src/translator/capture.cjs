/* eslint-disable @typescript-eslint/explicit-function-return-type, @typescript-eslint/no-require-imports -- plain CommonJS for Electron, no types to declare */
// Reference pictures for Weblate: walks the translator build through the scenes in scenes.json,
// takes a picture of each, notes which strings are really visible on it (the key markers, see
// keymarks.ts), and uploads the pictures to Weblate linked to exactly those strings.
//
//   npm run translator:shots           build, capture and upload
//   npm run translator:shots:dry       build and capture only (pictures in out/translator-shots/)
//
// Electron reads its settings from the environment (an URL among its arguments stops it starting):
//   SHOTS_DRY=1 or --dry        capture only
//   WEBLATE_URL                 default https://contributor.fleshnote.org/
//   WEBLATE_TOKEN_FILE          default ~/.fleshnote/weblate-bot.token (the fleshnote-bot account)
//   WEBLATE_PROJECT/COMPONENT   default fleshnote / desktop
//   SHOTS_ONLY=name,name        capture only these scenes (and upload only those)
//
// Recording the replay (see README): with `npm run dev:translator:record` running,
// `electron src/translator/capture.cjs --record` walks the same scenes against the real backend,
// plus the ones marked recordOnly (the writes), and saves out/translator-shots/replay.raw.json.
//   RECORD_URL                  default http://localhost:5190/
const { app, BrowserWindow } = require('electron')
const fs = require('node:fs')
const path = require('node:path')
const http = require('node:http')
const os = require('node:os')

const ROOT = path.resolve(__dirname, '../..')
const BUILD = path.join(ROOT, 'out/translator')
const OUT = path.join(ROOT, 'out/translator-shots')
const SCENES = JSON.parse(fs.readFileSync(path.join(__dirname, 'scenes.json'), 'utf8'))
const DRY = process.env.SHOTS_DRY === '1' || process.argv.includes('--dry')
const ONLY = (process.env.SHOTS_ONLY || '').split(',').filter(Boolean)
const RECORD = process.argv.includes('--record')
const RECORD_URL = process.env.RECORD_URL || 'http://localhost:5190/'
const WEBLATE = (process.env.WEBLATE_URL || 'https://contributor.fleshnote.org/').replace(
  /\/?$/,
  '/'
)
const PROJECT = process.env.WEBLATE_PROJECT || 'fleshnote'
const COMPONENT = process.env.WEBLATE_COMPONENT || 'desktop'
const TOKEN_FILE =
  process.env.WEBLATE_TOKEN_FILE || path.join(os.homedir(), '.fleshnote', 'weblate-bot.token')
const W = 1400
const H = 900

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const log = (...a) => console.log(...a)

// ── A local server for the static build ─────────────────────────────────────

const TYPES = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.wasm': 'application/wasm'
}

function serve() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const rel = decodeURIComponent(new URL(req.url, 'http://x').pathname).replace(/^\/+/, '')
      let file = path.join(BUILD, rel || 'index.html')
      if (!file.startsWith(BUILD)) return res.writeHead(403).end()
      if (fs.existsSync(file) && fs.statSync(file).isDirectory())
        file = path.join(file, 'index.html')
      if (!fs.existsSync(file)) return res.writeHead(404).end()
      res.writeHead(200, {
        'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream'
      })
      fs.createReadStream(file).pipe(res)
    })
    server.listen(0, '127.0.0.1', () => resolve(server))
  })
}

// ── In the page ─────────────────────────────────────────────────────────────

const PAGE_HELPERS = `
const vis = (e) => !!(e.offsetParent || e.getClientRects().length);
const label = (e) => (e.innerText || e.title || e.getAttribute('aria-label') || '').trim().replace(/\\s+/g, ' ').toLowerCase();
const clickEl = (el) => { el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); el.click(); };
const clickText = (t, n = 0) => {
  const want = t.toLowerCase();
  const els = [...document.querySelectorAll('button,[role=button],a,[role=tab],li,div,span')].filter((e) => vis(e) && label(e) === want);
  if (!els[n]) throw new Error('nothing labelled "' + t + '"');
  clickEl(els[n]);
};
const clickKey = (k, n = 0) => {
  const els = [...document.querySelectorAll('[data-fn-keys]')].filter((e) => vis(e) && e.getAttribute('data-fn-keys').split(' ').includes(k));
  if (!els[n]) throw new Error('no element shows ' + k);
  clickEl(els[n].closest('button,[role=button],a,[role=tab]') || els[n]);
};
const clickLeaf = (t) => {
  const el = [...document.querySelectorAll('*')].find((e) => vis(e) && e.childElementCount === 0 && e.textContent.trim() === t);
  if (!el) throw new Error('no text "' + t + '"');
  clickEl(el);
};
// Closes the topmost dialog: the last close button on the page (dialogs render at the end), a
// text one (×, Cancel, Close) or an icon-only one drawing the X (lines 18,6 → 6,18).
const isClose = (b) => {
  if (!vis(b)) return false;
  const text = b.innerText.trim().toLowerCase();
  if (['×', '✕', 'cancel', 'close'].includes(text)) return true;
  return !text && !!b.querySelector('line[x1="18"][y1="6"][x2="6"][y2="18"], path[d^="M18 6"]');
};
const closeDialogs = () => {
  const b = [...document.querySelectorAll('button')].filter(isClose).pop();
  if (!b) throw new Error('no dialog to close');
  b.click();
};
const escape = () => (document.activeElement || document.body).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true }));
// The strings a person sees: marked, on screen, and not covered by something else at its middle.
const visibleKeys = () => {
  const vw = innerWidth, vh = innerHeight, out = new Set();
  document.querySelectorAll('[data-fn-keys]').forEach((el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2 || r.bottom < 0 || r.right < 0 || r.top > vh || r.left > vw) return;
    const cs = getComputedStyle(el);
    if (cs.visibility === 'hidden' || Number(cs.opacity) === 0) return;
    const x = Math.min(Math.max(r.left + Math.min(r.width / 2, 40), 1), vw - 2);
    const y = Math.min(Math.max(r.top + Math.min(r.height / 2, 10), 1), vh - 2);
    const hit = document.elementFromPoint(x, y);
    if (!hit || !(hit === el || el.contains(hit) || hit.contains(el))) return;
    for (const k of el.getAttribute('data-fn-keys').split(' ')) if (k) out.add(k);
  });
  return [...out].sort();
};
`

const stepJs = (s) => {
  if (s.click) return `clickText(${JSON.stringify(s.click)}, ${s.n || 0})`
  if (s.clickKey) return `clickKey(${JSON.stringify(s.clickKey)}, ${s.n || 0})`
  if (s.clickLeaf) return `clickLeaf(${JSON.stringify(s.clickLeaf)})`
  if (s.escape) return 'escape()'
  if (s.close) return 'closeDialogs()'
  if (s.js) return s.js
  throw new Error('unknown step ' + JSON.stringify(s))
}

async function capture(win) {
  const run = (js) =>
    win.webContents.executeJavaScript(`(async () => { ${PAGE_HELPERS}\n${js} })()`)
  const overlay = (on) =>
    run(
      `const h = document.getElementById('fn-translator'); if (h) h.style.display = ${on ? "''" : "'none'"}`
    )
  fs.rmSync(OUT, { recursive: true, force: true })
  fs.mkdirSync(OUT, { recursive: true })
  const shots = []
  for (const scene of SCENES) {
    if (scene.recordOnly && !RECORD) continue
    let failed = null
    for (const s of scene.steps || []) {
      try {
        await run(stepJs(s))
      } catch (e) {
        failed = e.message
        break
      }
      await sleep(s.wait ?? 1200)
    }
    if (failed) {
      log(`  ✗ ${scene.name}: ${failed}`)
      continue
    }
    await sleep(scene.wait ?? 600)
    if (!scene.recordOnly && (!ONLY.length || ONLY.includes(scene.name))) {
      await overlay(false)
      await sleep(150)
      win.webContents.invalidate()
      await sleep(250)
      const keys = await run('return visibleKeys()')
      const file = path.join(OUT, `${scene.name}.png`)
      fs.writeFileSync(file, (await win.webContents.capturePage()).toPNG())
      await overlay(true)
      shots.push({ name: scene.name, title: scene.title || scene.name, file, keys })
      log(`  ✓ ${scene.name}: ${keys.length} strings`)
    }
    for (const s of scene.after || []) {
      try {
        await run(stepJs(s))
      } catch (e) {
        log(`  ! ${scene.name} (after): ${e.message}`)
      }
      await sleep(s.wait ?? 800)
    }
  }
  fs.writeFileSync(
    path.join(OUT, 'shots.json'),
    JSON.stringify(
      shots.map(({ name, title, keys }) => ({ name, title, keys })),
      null,
      1
    )
  )
  return shots
}

// ── Weblate ─────────────────────────────────────────────────────────────────

function weblate(token) {
  const call = async (method, url, body) => {
    const full = /^https?:/.test(url) ? url : WEBLATE + url
    const init = {
      method,
      headers: { Authorization: `Token ${token}`, Accept: 'application/json' }
    }
    if (body instanceof FormData) init.body = body
    else if (body) {
      init.headers['Content-Type'] = 'application/json'
      init.body = JSON.stringify(body)
    }
    const res = await fetch(full, init)
    if (!res.ok)
      throw new Error(`${method} ${full}: ${res.status} ${(await res.text()).slice(0, 200)}`)
    return res.status === 204 ? null : res.json()
  }
  const all = async (url) => {
    const out = []
    for (let next = url; next;) {
      const page = await call('GET', next)
      out.push(...page.results)
      next = page.next
    }
    return out
  }
  return { call, all }
}

async function upload(shots) {
  const token = fs.readFileSync(TOKEN_FILE, 'utf8').trim()
  const api = weblate(token)
  // the source strings: key → unit
  const units = await api.all(`api/translations/${PROJECT}/${COMPONENT}/en/units/?page_size=1000`)
  const unitByKey = new Map(units.map((u) => [u.context, u]))
  const idOf = (url) => Number(String(url).replace(/\/$/, '').split('/').pop())
  const existing = await api.all(`api/components/${PROJECT}/${COMPONENT}/screenshots/`)
  let linked = 0
  const unknown = new Set()
  for (const shot of shots) {
    const image = new Blob([fs.readFileSync(shot.file)], { type: 'image/png' })
    let ss = existing.find((s) => s.name === shot.title)
    if (ss) ss.id = idOf(ss.url)
    if (ss) {
      const form = new FormData()
      form.append('image', image, `${shot.name}.png`)
      await api.call('POST', `api/screenshots/${ss.id}/file/`, form)
      ss = { ...(await api.call('GET', `api/screenshots/${ss.id}/`)), id: ss.id }
    } else {
      const form = new FormData()
      form.append('name', shot.title)
      form.append('project_slug', PROJECT)
      form.append('component_slug', COMPONENT)
      form.append('language_code', 'en')
      form.append('image', image, `${shot.name}.png`)
      ss = await api.call('POST', 'api/screenshots/', form)
    }
    ss.id = idOf(ss.url)
    const want = new Set()
    for (const k of shot.keys) {
      const u = unitByKey.get(k)
      if (u) want.add(u.id)
      else unknown.add(k)
    }
    const have = new Set((ss.units || []).map(idOf))
    for (const id of want)
      if (!have.has(id)) await api.call('POST', `api/screenshots/${ss.id}/units/`, { unit_id: id })
    for (const id of have)
      if (!want.has(id)) await api.call('DELETE', `api/screenshots/${ss.id}/units/${id}/`)
    linked += want.size
    log(`  ↑ ${shot.title}: ${want.size} strings`)
  }
  log(`uploaded ${shots.length} pictures, ${linked} links`)
  if (unknown.size)
    log(
      `not in Weblate (yet): ${[...unknown].slice(0, 15).join(', ')}${unknown.size > 15 ? ' …' : ''}`
    )
}

// ── Run ─────────────────────────────────────────────────────────────────────

app.on('window-all-closed', () => {})
app.whenReady().then(async () => {
  let code = 0
  const server = RECORD ? null : await serve()
  try {
    if (!RECORD && !fs.existsSync(path.join(BUILD, 'index.html')))
      throw new Error('no build: run npm run build:translator')
    const win = new BrowserWindow({
      width: W,
      height: H,
      show: false,
      webPreferences: { offscreen: true, partition: `capture-${Date.now()}` }
    })
    win.webContents.setZoomFactor(1)
    const saved = new Promise((resolve) => {
      win.webContents.session.on('will-download', (_e, item) => {
        const to = path.join(OUT, 'replay.raw.json')
        item.setSavePath(to)
        item.once('done', () => resolve(to))
      })
    })
    await win
      .loadURL(RECORD ? RECORD_URL : `http://127.0.0.1:${server.address().port}/`)
      .catch(() => {})
    await sleep(3500)
    log('capturing')
    const shots = await capture(win)
    log(`${shots.length} pictures in ${OUT}`)
    if (RECORD) {
      await win.webContents.executeJavaScript(
        "document.getElementById('fn-translator').shadowRoot.querySelector('.save').click()"
      )
      log(`recording saved: ${await saved}`)
      log('next: node src/translator/clean-replay.mjs out/translator-shots/replay.raw.json')
    } else if (!DRY) await upload(shots)
  } catch (e) {
    console.error(e.message || e)
    code = 1
  }
  server?.close()
  app.exit(code)
})
