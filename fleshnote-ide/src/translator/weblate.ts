/* eslint-disable @typescript-eslint/no-explicit-any -- Weblate API answers are untyped JSON */
// Where Weblate is, and what the translator build reads from it. The build runs at
// contributor.fleshnote.org/ide/ with Weblate on the same host, so its public API needs no
// CORS. Set at build time:
//   VITE_WEBLATE_URL        Weblate's address, e.g. https://contributor.fleshnote.org/ ('' = none)
//   VITE_WEBLATE_PROJECT    the project slug (default fleshnote)
//   VITE_WEBLATE_COMPONENT  the component slug (default desktop)

const BASE = (import.meta.env.VITE_WEBLATE_URL ?? '').replace(/\/?$/, '/')
const ON = BASE !== '/'
const PROJECT = import.meta.env.VITE_WEBLATE_PROJECT || 'fleshnote'
const COMPONENT = import.meta.env.VITE_WEBLATE_COMPONENT || 'desktop'

const LANG_KEY = 'fn_translator_lang'

/** The language the translator works on; English until they pick one. */
export const pickedLanguage = (): string => localStorage.getItem(LANG_KEY) || 'en'
export const pickLanguage = (lang: string): void => localStorage.setItem(LANG_KEY, lang)

const fileCache = new Map<string, Promise<Record<string, unknown> | null>>()

async function getJSON(path: string): Promise<any> {
  const res = await fetch(/^https?:/.test(path) ? path : BASE + path, {
    credentials: 'include',
    headers: { Accept: 'application/json' }
  })
  if (!res.ok) throw new Error(`${path}: ${res.status}`)
  return res.json()
}

export const weblate = {
  on: ON,
  base: BASE,

  /** The translation file as Weblate has it now (accepted strings, not yet merged), or null. */
  file(lang: string): Promise<Record<string, unknown> | null> {
    if (!ON) return Promise.resolve(null)
    if (!fileCache.has(lang)) {
      fileCache.set(
        lang,
        getJSON(`api/translations/${PROJECT}/${COMPONENT}/${encodeURIComponent(lang)}/file/`).catch(
          () => {
            fileCache.delete(lang)
            return null
          }
        )
      )
    }
    return fileCache.get(lang)!
  },

  /** Language codes Weblate has for the component, or null when it can't be reached. */
  async languages(): Promise<{ code: string; name: string }[] | null> {
    if (!ON) return null
    try {
      const out: { code: string; name: string }[] = []
      let path: string | null = `api/components/${PROJECT}/${COMPONENT}/translations/`
      for (let page = 0; path && page < 10; page++) {
        const data = await getJSON(path)
        for (const t of data.results || [])
          out.push({ code: t.language_code, name: t.language?.name || t.language_code })
        path = data.next ? String(data.next) : null
      }
      return out
    } catch {
      return null
    }
  },

  /** Weblate's page for one string in one language. */
  stringUrl(lang: string, key: string): string {
    const q = encodeURIComponent(`key:"${key}"`)
    return `${BASE}translate/${PROJECT}/${COMPONENT}/${encodeURIComponent(lang)}/?q=${q}`
  },

  /** The project's page: languages, progress, how to join. */
  projectUrl(): string {
    return `${BASE}projects/${PROJECT}/${COMPONENT}/`
  }
}
