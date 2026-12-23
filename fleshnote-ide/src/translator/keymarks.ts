// Key markers for the translator build: every string i18next returns gets an invisible tail that
// names its key. A DOM observer reads the tails, takes them out again, and leaves the keys on the
// element as data-fn-keys, so the overlay knows which string is where.
//
// A tail is START, then the key's number in 14 bits of zero-width characters (ZERO for 0, ONE
// for 1), then END. The characters are invisible and take no width, so a string looks the same
// for the moment between React writing it and the observer cleaning it.
import i18n from '@renderer/i18n'

const START = '\u2063' // invisible separator
const END = '\u2064' // invisible plus
const ZERO = '\u200b' // zero-width space
const ONE = '\u200c' // zero-width non-joiner
const BITS = 14 // up to 16384 keys
const TAIL = new RegExp(`${START}([${ZERO}${ONE}]{${BITS}})${END}`, 'g')
// a tail cut short (a string sliced after t()) leaves stray characters: those go too
const STRAY = new RegExp(`[${START}${END}]|[${ZERO}${ONE}]{2,}`, 'g')

const keyIds = new Map<string, number>()
const keyNames: string[] = []

function tail(key: string): string {
  let id = keyIds.get(key)
  if (id === undefined) {
    id = keyNames.length
    if (id >= 1 << BITS) return ''
    keyIds.set(key, id)
    keyNames.push(key)
  }
  let bits = ''
  for (let i = BITS - 1; i >= 0; i--) bits += (id >> i) & 1 ? ONE : ZERO
  return START + bits + END
}

/** The keys in a string, and the string without its tails. */
export function readTails(s: string): { keys: string[]; text: string } {
  if (s.indexOf(START) < 0) return { keys: [], text: s }
  const keys: string[] = []
  const text = s
    .replace(TAIL, (_m, bits: string) => {
      let id = 0
      for (const c of bits) id = (id << 1) | (c === ONE ? 1 : 0)
      const key = keyNames[id]
      if (key && !keys.includes(key)) keys.push(key)
      return ''
    })
    .replace(STRAY, '')
  return { keys, text }
}

const ATTRS = ['title', 'placeholder', 'aria-label', 'alt']
export const KEYS_ATTR = 'data-fn-keys'

// Where each key came from: a text node, or one attribute of an element. An element's
// data-fn-keys is worked out again from these after every change, so it never keeps a key the
// element no longer shows.
const textKeys = new WeakMap<Text, string[]>()
const attrKeys = new WeakMap<Element, Record<string, string[]>>()

function refresh(el: Element | null): void {
  if (!el) return
  const all = new Set<string>()
  for (const ks of Object.values(attrKeys.get(el) || {})) ks.forEach((k) => all.add(k))
  el.childNodes.forEach((n) => {
    if (n.nodeType === Node.TEXT_NODE) textKeys.get(n as Text)?.forEach((k) => all.add(k))
  })
  const v = [...all].join(' ')
  if (v) {
    if (el.getAttribute(KEYS_ATTR) !== v) el.setAttribute(KEYS_ATTR, v)
  } else if (el.hasAttribute(KEYS_ATTR)) el.removeAttribute(KEYS_ATTR)
}

// What the observer itself wrote: its own change comes back as a mutation, which must not
// count as the app showing new text.
const wroteText = new WeakMap<Text, string>()
const wroteAttr = new WeakMap<Element, Record<string, string>>()

function cleanText(node: Text): void {
  if (wroteText.get(node) === node.data) return
  const { keys, text } = readTails(node.data)
  if (text !== node.data) {
    node.data = text
    wroteText.set(node, text)
    textKeys.set(node, keys)
  } else {
    wroteText.delete(node)
    if (!textKeys.has(node)) return
    textKeys.delete(node) // the app put plain text here
  }
  refresh(node.parentElement)
}

function cleanAttrs(el: Element, only?: string): void {
  let changed = false
  const rec = attrKeys.get(el) || {}
  const wrote = wroteAttr.get(el) || {}
  for (const a of only ? [only] : ATTRS) {
    const v = el.getAttribute(a)
    if (v !== null && wrote[a] === v) continue
    if (v && v.indexOf(START) >= 0) {
      const { keys, text } = readTails(v)
      wrote[a] = text
      rec[a] = keys
      el.setAttribute(a, text)
      changed = true
    } else if (rec[a]) {
      delete rec[a] // the app put text of its own here
      delete wrote[a]
      changed = true
    }
  }
  attrKeys.set(el, rec)
  wroteAttr.set(el, wrote)
  if (changed) refresh(el)
}

function cleanTree(root: Node): void {
  if (root.nodeType === Node.TEXT_NODE) return cleanText(root as Text)
  if (root.nodeType !== Node.ELEMENT_NODE && root.nodeType !== Node.DOCUMENT_NODE) return
  if (root.nodeType === Node.ELEMENT_NODE) cleanAttrs(root as Element)
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT)
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (n.nodeType === Node.TEXT_NODE) cleanText(n as Text)
    else cleanAttrs(n as Element)
  }
}

/** Every key's English and current text are read from i18next; the tails only name them. */
export function installKeyMarks(): void {
  i18n.use({
    type: 'postProcessor',
    name: 'fnKeys',
    process(value: unknown, key: string | string[]) {
      if (typeof value !== 'string' || !value) return value
      const k = Array.isArray(key) ? key[0] : key
      return k ? value + tail(k) : value
    }
  } as never)
  const opts = i18n.options as { postProcess?: string[] | false }
  opts.postProcess = ['fnKeys']

  const observer = new MutationObserver((records) => {
    for (const r of records) {
      if (r.type === 'characterData') cleanText(r.target as Text)
      else if (r.type === 'attributes')
        cleanAttrs(r.target as Element, r.attributeName || undefined)
      else {
        r.addedNodes.forEach(cleanTree)
        if (r.removedNodes.length && r.target.nodeType === Node.ELEMENT_NODE)
          refresh(r.target as Element)
      }
    }
  })
  const start = (): void => {
    cleanTree(document.documentElement)
    observer.observe(document.documentElement, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
      attributeFilter: ATTRS
    })
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start)
  else start()
}

/** The keys an element shows: its own, or its nearest marked ancestor's. */
export function keysAt(el: Element | null): { el: Element; keys: string[] } | null {
  for (let e = el; e && e !== document.body; e = e.parentElement) {
    const v = e.getAttribute(KEYS_ATTR)
    if (v) return { el: e, keys: v.split(' ') }
  }
  return null
}

/** Every key on screen now, with the elements that show it. */
export function keysOnScreen(): Map<string, Element[]> {
  const out = new Map<string, Element[]>()
  document.querySelectorAll(`[${KEYS_ATTR}]`).forEach((el) => {
    const r = el.getBoundingClientRect()
    if (!r.width && !r.height) return
    for (const k of (el.getAttribute(KEYS_ATTR) || '').split(' ')) {
      if (!k) continue
      if (!out.has(k)) out.set(k, [])
      out.get(k)!.push(el)
    }
  })
  return out
}
