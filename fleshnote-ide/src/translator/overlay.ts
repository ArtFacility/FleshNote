// The translator build's own controls, on top of the app: a small bar, the hover outline and the
// string panel. Plain DOM in a shadow root, so the app's styles and React never touch it.
//
//   Inspect   hover any text to outline it and see its key; click to open it in the panel
//             (the click doesn't reach the app). Esc leaves inspect mode.
//   On screen every string the current screen shows, missing ones first; click one to find it.
//   Language  the language being translated; the app switches to it, loading Weblate's strings.
import i18n from '@renderer/i18n'
import { keysAt, keysOnScreen } from './keymarks'
import { weblate, pickedLanguage, pickLanguage } from './weblate'
import { RECORD, recording } from './backend'

const UI = {
  en: {
    inspect: 'Inspect',
    onScreen: 'On screen',
    language: 'Language',
    project: 'Weblate',
    openString: 'Open in Weblate',
    missing: 'Not translated yet',
    english: 'English',
    pickLanguage: 'Pick a language to translate.',
    close: 'Close',
    find: 'Find',
    none: 'No strings on this screen.',
    save: 'Save recording',
    broke: 'This screen stopped working.',
    reload: 'Reload'
  },
  hu: {
    inspect: 'Vizsgálat',
    onScreen: 'Képernyőn',
    language: 'Nyelv',
    project: 'Weblate',
    openString: 'Megnyitás a Weblate-ben',
    missing: 'Még nincs lefordítva',
    english: 'Angol',
    pickLanguage: 'Válassz nyelvet a fordításhoz.',
    close: 'Bezárás',
    find: 'Keresés',
    none: 'Ezen a képernyőn nincs szöveg.',
    save: 'Felvétel mentése',
    broke: 'Ez a képernyő leállt.',
    reload: 'Újratöltés'
  }
}
const L = navigator.language?.toLowerCase().startsWith('hu') ? UI.hu : UI.en

const CSS = `
:host { all: initial; }
* { box-sizing: border-box; font-family: ui-sans-serif, system-ui, sans-serif; }
.bar { position: fixed; z-index: 2147483646; right: 12px; bottom: 12px; display: flex; gap: 0;
  background: #14161b; border: 1px solid #3a3d46; color: #e6e1d6; font-size: 12px; box-shadow: 0 6px 24px #0008; }
.bar > * { border: 0; border-inline-start: 1px solid #3a3d46; background: none; color: inherit; font: inherit;
  padding: 7px 10px; cursor: pointer; text-decoration: none; display: flex; align-items: center; gap: 6px; }
.bar > :first-child { border-inline-start: 0; }
.bar > button:hover, .bar > a:hover { background: #22252c; }
.bar .on { background: #d6a24e22; color: #e3b366; }
.bar select { background: #14161b; color: inherit; border: 0; font: inherit; padding: 0; cursor: pointer; }
.mark { position: fixed; z-index: 2147483645; pointer-events: none; outline: 2px solid #e3b366;
  background: #e3b3661a; transition: all .06s; display: none; }
.mark.pulse { animation: pulse 1.4s ease-out 2; }
@keyframes pulse { 0% { outline-offset: 6px; } 100% { outline-offset: 0; } }
.tag { position: fixed; z-index: 2147483646; pointer-events: none; background: #e3b366; color: #14161b;
  font: 600 11px ui-monospace, monospace; padding: 2px 6px; display: none; max-width: 60vw;
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.panel { position: fixed; z-index: 2147483646; top: 0; right: 0; bottom: 0; width: min(400px, 100vw);
  background: #14161b; color: #e6e1d6; border-inline-start: 1px solid #3a3d46; display: none;
  flex-direction: column; box-shadow: -8px 0 32px #0008; font-size: 13px; }
.panel.open { display: flex; }
.head { display: flex; align-items: center; justify-content: space-between; padding: 12px 14px;
  border-bottom: 1px solid #3a3d46; font: 600 11px ui-monospace, monospace; letter-spacing: 1.5px;
  text-transform: uppercase; color: #e3b366; }
.head button { background: none; border: 1px solid #3a3d46; color: #e6e1d6; cursor: pointer; padding: 3px 8px; font: inherit; }
.list { overflow: auto; padding: 6px 0; }
.item { padding: 10px 14px; border-bottom: 1px solid #23262d; display: flex; flex-direction: column; gap: 5px; }
.key { font: 11px ui-monospace, monospace; color: #8d8a83; word-break: break-all; }
.en { color: #b9b4a8; }
.tr { color: #f1ede4; }
.tr.missing { color: #d07a6a; font-style: italic; }
.row { display: flex; gap: 8px; flex-wrap: wrap; }
.row a, .row button { color: #e3b366; background: none; border: 1px solid #3a3d46; padding: 3px 8px;
  font: 11px ui-monospace, monospace; cursor: pointer; text-decoration: none; }
.hint { color: #8d8a83; padding: 14px; }
.broke { position: fixed; z-index: 2147483646; inset: 0; display: none; align-items: center; justify-content: center;
  flex-direction: column; gap: 14px; background: #0d0e11; color: #e6e1d6; font-size: 14px; }
.broke.on { display: flex; }
.broke button { background: #e3b366; color: #14161b; border: 0; padding: 8px 18px; font: 600 12px ui-monospace, monospace;
  letter-spacing: 1px; text-transform: uppercase; cursor: pointer; }
`

let inspecting = false
let lang = pickedLanguage()

// A plural key's text is stored under key_one, key_other… (i18next JSON v4).
const resource = (lng: string, key: string): string | undefined => {
  for (const k of [key, `${key}_other`, `${key}_one`]) {
    const v = i18n.getResource(lng, 'translation', k)
    if (typeof v === 'string' && v !== '') return v // Weblate writes untranslated strings as ""
  }
  return undefined
}

export function installOverlay(): void {
  ;(window as unknown as { __fnTranslator: unknown }).__fnTranslator = { i18n }
  const host = document.createElement('div')
  host.id = 'fn-translator'
  const root = host.attachShadow({ mode: 'open' })
  root.innerHTML = `<style>${CSS}</style>
    <div class="mark"></div><div class="tag"></div>
    <div class="broke" role="alert"><span>${L.broke}</span><button type="button" class="reload">${L.reload}</button></div>
    <aside class="panel" aria-live="polite"><div class="head"><span class="title"></span>
      <button type="button" class="close">${L.close}</button></div><div class="list"></div></aside>
    <div class="bar" role="toolbar">
      <button type="button" class="inspect" aria-pressed="false">⌖ ${L.inspect}</button>
      <button type="button" class="screen">${L.onScreen}</button>
      <label>${L.language} <select class="lang"></select></label>
      ${weblate.on ? `<a class="proj" target="_blank" rel="noreferrer" href="${weblate.projectUrl()}">${L.project} ↗</a>` : ''}
      ${RECORD ? `<button type="button" class="save">${L.save}</button>` : ''}
    </div>`
  document.body.appendChild(host)

  const $ = <T extends Element>(sel: string): T => root.querySelector(sel) as T
  const mark = $<HTMLDivElement>('.mark')
  const tag = $<HTMLDivElement>('.tag')
  const panel = $<HTMLElement>('.panel')
  const list = $<HTMLDivElement>('.list')
  const inspectBtn = $<HTMLButtonElement>('.inspect')

  const ours = (e: Event): boolean => e.composedPath().includes(host)

  function show(el: Element | null, label?: string): void {
    if (!el) {
      mark.style.display = tag.style.display = 'none'
      return
    }
    const r = el.getBoundingClientRect()
    Object.assign(mark.style, {
      display: 'block',
      left: `${r.left}px`,
      top: `${r.top}px`,
      width: `${r.width}px`,
      height: `${r.height}px`
    })
    if (label) {
      tag.textContent = label
      Object.assign(tag.style, {
        display: 'block',
        left: `${Math.max(0, r.left)}px`,
        top: `${Math.max(0, r.top - 20)}px`
      })
    } else tag.style.display = 'none'
  }

  function setInspect(on: boolean): void {
    inspecting = on
    inspectBtn.classList.toggle('on', on)
    inspectBtn.setAttribute('aria-pressed', String(on))
    if (!on) show(null)
  }

  function item(key: string, el?: Element): HTMLDivElement {
    const div = document.createElement('div')
    div.className = 'item'
    const en = resource('en', key)
    const tr = lang === 'en' ? undefined : resource(lang, key)
    const k = document.createElement('span')
    k.className = 'key'
    k.textContent = key
    const enEl = document.createElement('span')
    enEl.className = 'en'
    enEl.textContent = en ?? ''
    div.append(k, enEl)
    if (lang !== 'en') {
      const trEl = document.createElement('span')
      trEl.className = 'tr' + (tr === undefined ? ' missing' : '')
      trEl.textContent = tr ?? L.missing
      div.append(trEl)
    }
    const row = document.createElement('div')
    row.className = 'row'
    if (weblate.on && lang !== 'en') {
      const a = document.createElement('a')
      a.href = weblate.stringUrl(lang, key)
      a.target = '_blank'
      a.rel = 'noreferrer'
      a.textContent = `${L.openString} ↗`
      row.append(a)
    }
    if (el) {
      const b = document.createElement('button')
      b.type = 'button'
      b.textContent = L.find
      b.onclick = () => locate(el)
      row.append(b)
    }
    if (row.childNodes.length) div.append(row)
    return div
  }

  function openPanel(title: string, entries: [string, Element | undefined][]): void {
    $<HTMLSpanElement>('.title').textContent = title
    list.replaceChildren()
    if (lang === 'en') {
      const p = document.createElement('p')
      p.className = 'hint'
      p.textContent = L.pickLanguage
      list.append(p)
    }
    if (!entries.length) {
      const p = document.createElement('p')
      p.className = 'hint'
      p.textContent = L.none
      list.append(p)
    }
    for (const [key, el] of entries) list.append(item(key, el))
    panel.classList.add('open')
  }

  function locate(el: Element): void {
    el.scrollIntoView({ block: 'center', behavior: 'smooth' })
    setTimeout(() => {
      show(el)
      mark.classList.remove('pulse')
      void mark.offsetWidth
      mark.classList.add('pulse')
      setTimeout(() => !inspecting && show(null), 2800)
    }, 250)
  }

  // ── Inspect ───────────────────────────────────────────────────────────────
  inspectBtn.onclick = () => setInspect(!inspecting)
  window.addEventListener(
    'mousemove',
    (e) => {
      if (!inspecting || ours(e)) return
      const hit = keysAt(e.target as Element)
      show(hit?.el ?? null, hit?.keys.join(' · '))
    },
    true
  )
  const swallow = (e: Event): void => {
    if (!inspecting || ours(e)) return
    e.preventDefault()
    e.stopPropagation()
  }
  for (const t of ['mousedown', 'mouseup', 'pointerdown', 'pointerup', 'dblclick', 'contextmenu']) {
    window.addEventListener(t, swallow, true)
  }
  window.addEventListener(
    'click',
    (e) => {
      if (!inspecting || ours(e)) return
      e.preventDefault()
      e.stopPropagation()
      const hit = keysAt(e.target as Element)
      if (hit)
        openPanel(
          hit.keys.length > 1 ? `${hit.keys.length}` : hit.keys[0],
          hit.keys.map((k) => [k, hit.el])
        )
    },
    true
  )
  window.addEventListener(
    'keydown',
    (e) => {
      if (e.key !== 'Escape') return
      if (inspecting) setInspect(false)
      else panel.classList.remove('open')
    },
    true
  )
  $<HTMLButtonElement>('.close').onclick = () => panel.classList.remove('open')

  // ── On screen ─────────────────────────────────────────────────────────────
  $<HTMLButtonElement>('.screen').onclick = () => {
    const found = keysOnScreen()
    const entries = [...found.entries()].map(([k, els]) => [k, els[0]] as [string, Element])
    const missing = (k: string): number =>
      lang !== 'en' && resource(lang, k) === undefined ? 0 : 1
    entries.sort((a, b) => missing(a[0]) - missing(b[0]) || a[0].localeCompare(b[0]))
    openPanel(`${L.onScreen} · ${entries.length}`, entries)
  }

  // ── Language ──────────────────────────────────────────────────────────────
  const select = $<HTMLSelectElement>('.lang')
  const shippedLangs = Object.keys(
    import.meta.glob('../renderer/src/locales/*/translation.json')
  ).map((p) => p.split('/').slice(-2)[0])
  const fill = (codes: { code: string; name: string }[]): void => {
    const names = new Intl.DisplayNames([navigator.language || 'en'], { type: 'language' })
    const all = new Map<string, string>()
    for (const c of [...shippedLangs.map((code) => ({ code, name: '' })), ...codes]) {
      if (all.has(c.code)) continue
      let name = c.name
      try {
        name = names.of(c.code) || c.name || c.code
      } catch {
        name = c.name || c.code
      }
      all.set(c.code, name)
    }
    if (!all.has(lang)) all.set(lang, lang)
    select.replaceChildren(
      ...[...all.entries()]
        .sort((a, b) => (a[0] === 'en' ? -1 : b[0] === 'en' ? 1 : a[1].localeCompare(b[1])))
        .map(([code, name]) => new Option(`${name} (${code})`, code, false, code === lang))
    )
  }
  fill([])
  weblate.languages().then((l) => l && fill(l))
  const setLang = (l: string): void => {
    if (!l || l === lang) return
    lang = l
    pickLanguage(l)
    if (![...select.options].some((o) => o.value === l)) select.add(new Option(l, l))
    select.value = l
    panel.classList.remove('open')
  }
  select.onchange = () => {
    setLang(select.value)
    if (i18n.language !== lang) i18n.changeLanguage(lang)
  }
  // a language picked in the app's own menu is the one being translated too
  i18n.on('languageChanged', (l) => setLang(l))

  // ── A crash ───────────────────────────────────────────────────────────────
  // Answers the replay never recorded can break a screen; React then leaves the page empty.
  const broke = $<HTMLDivElement>('.broke')
  const checkBroken = (): void => {
    setTimeout(() => {
      if (!document.getElementById('root')?.childElementCount) broke.classList.add('on')
    }, 300)
  }
  window.addEventListener('error', checkBroken)
  window.addEventListener('unhandledrejection', checkBroken)
  $<HTMLButtonElement>('.reload').onclick = () => location.reload()

  // ── Recording ─────────────────────────────────────────────────────────────
  if (RECORD) {
    $<HTMLButtonElement>('.save').onclick = () => {
      const url = URL.createObjectURL(
        new Blob([JSON.stringify(recording())], { type: 'application/json' })
      )
      const a = document.createElement('a')
      a.href = url
      a.download = 'replay.json'
      a.click()
      setTimeout(() => URL.revokeObjectURL(url), 2000)
    }
  }
}
