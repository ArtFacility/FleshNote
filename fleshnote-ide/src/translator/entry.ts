// The translator build's entry (vite.translator.config.mjs). The preload goes first, so
// window.api is there when i18next starts and asks for English; then the key markers, before the
// app renders its first string; then the browser build as usual (its own import of the preload is
// the same module, run once); then the overlay.
import '../preload/index'
import i18n from '@renderer/i18n'
import { installKeyMarks } from './keymarks'
import { installOverlay } from './overlay'
import { pickedLanguage } from './weblate'

installKeyMarks()
await import('../web/entry')
installOverlay()
if (pickedLanguage() !== i18n.language) i18n.changeLanguage(pickedLanguage())
