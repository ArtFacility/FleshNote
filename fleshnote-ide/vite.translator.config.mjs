// The translator build of FleshNote (contributor.fleshnote.org/ide/): the browser build
// (vite.web.config.mjs) with no server behind it. Answers are replayed from
// src/translator/replay.json, every string carries its key for the overlay, and translations load
// from Weblate. See src/translator/ and fleshnote-platform docs/TRANSLATION_SITE_PLAN.md.
//
//   npm run build:translator          → out/translator (static files)
//   npm run dev:translator:record     → records replay.json against web_main.py on :8100
import { resolve } from 'path'
import { defineConfig, loadEnv, mergeConfig } from 'vite'
import web from './vite.web.config.mjs'

const root = resolve(import.meta.dirname)
const posix = (p) => p.replace(/\\/g, '/')
const webDir = posix(resolve(root, 'src/web'))
const trDir = posix(resolve(root, 'src/translator'))

// src/web's backend and handlers, swapped for the translator's own, except where the translator
// modules themselves import them (they wrap the originals).
const SWAP = { 'backend.ts': 'backend.ts', 'handlers.ts': 'handlers.ts' }

function swapWebModules() {
  return {
    name: 'fleshnote-translator-swap',
    enforce: 'pre',
    async resolveId(source, importer, options) {
      if (!importer || posix(importer).startsWith(trDir)) return null
      const hit = await this.resolve(source, importer, { ...options, skipSelf: true })
      if (!hit) return null
      const id = posix(hit.id).replace(/\?.*$/, '')
      for (const [from, to] of Object.entries(SWAP)) {
        const base = from.replace(/\.ts$/, '')
        if (id === `${webDir}/${from}` || id === `${webDir}/${base}`) return `${trDir}/${to}`
      }
      return null
    }
  }
}

// The page's CSP allows only its own origin; Weblate on another origin (a test setup) is added.
function allowWeblate(url) {
  let origin = ''
  try {
    origin = url ? new URL(url).origin : ''
  } catch {
    origin = ''
  }
  return {
    name: 'fleshnote-translator-csp',
    transformIndexHtml: (html) =>
      origin
        ? html.replace("default-src 'self';", `default-src 'self'; connect-src 'self' ${origin};`)
        : html
  }
}

export default defineConfig(({ mode }) => {
  const record = mode === 'record'
  return mergeConfig(web, {
    root: resolve(root, 'src/translator'),
    define: {
      'import.meta.env.VITE_FLESHNOTE_TRANSLATOR': 'true',
      'import.meta.env.VITE_TRANSLATOR_RECORD': JSON.stringify(record ? '1' : '0')
    },
    plugins: [
      swapWebModules(),
      allowWeblate(loadEnv(mode, root, 'VITE_').VITE_WEBLATE_URL ?? process.env.VITE_WEBLATE_URL)
    ],
    server: record
      ? { port: 5190, strictPort: true, proxy: { '/api': 'http://127.0.0.1:8100' } }
      : undefined,
    build: {
      outDir: resolve(root, 'out/translator'),
      emptyOutDir: true,
      target: 'es2022'
    }
  })
})
