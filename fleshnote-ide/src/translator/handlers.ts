/* eslint-disable @typescript-eslint/no-explicit-any -- values crossing the IPC boundary are untyped, as in the preload (window.api: unknown) */
// The browser handlers (src/web/handlers.ts) with the translator build's own versions on top
// (vite.translator.config.mjs puts this module in place of that one for src/web/electron.ts).
//
// - Translations come from Weblate when the build knows where it is, so translators see their
//   work in the app before it is merged; the shipped files are the fallback.
// - The app's settings live in memory, with the language the translator picked.
import { webHandlers as base } from '../web/handlers'
import { mainConstants } from 'virtual:fleshnote-lifted'
import { RECORD } from './backend'
import { weblate, pickedLanguage } from './weblate'

const bundled = import.meta.glob('../renderer/src/locales/*/translation.json')

async function shipped(lang: string): Promise<Record<string, any>> {
  const load = bundled[`../renderer/src/locales/${lang}/translation.json`]
  return load ? (((await load()) as any).default ?? {}) : {}
}

let config: Record<string, any> = {
  workspacePath: '/translator/workspace',
  hotkeys: { ...mainConstants.DEFAULT_HOTKEYS }
}

export const webHandlers = {
  ...base,
  'api:loadTranslations': async (_e: unknown, lang: string) => {
    if (lang !== 'en') {
      const live = await weblate.file(lang)
      if (live) return live
    }
    return shipped(lang)
  },
  ...(RECORD
    ? {}
    : {
        'api:getGlobalConfig': async () => ({ ...config, language: pickedLanguage() }),
        'api:updateGlobalConfig': async (_e: unknown, conf: Record<string, any>) => {
          config = { ...config, ...(conf || {}), workspacePath: config.workspacePath }
          return { ...config, language: pickedLanguage() }
        }
      })
}
