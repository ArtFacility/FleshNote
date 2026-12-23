# The translator build

FleshNote as translators see it at `contributor.fleshnote.org/ide/`: the browser build with no
server behind it, every string clickable, and the strings of the language being translated
loaded from Weblate. Plan and decisions: `fleshnote-platform/docs/TRANSLATION_SITE_PLAN.md`.

| File | What it does |
| :--- | :--- |
| `entry.ts` | Starts the preload, the key markers, the browser build, then the overlay. |
| `keymarks.ts` | An i18next post-processor appends an invisible tail naming the key to every string. A DOM observer removes the tails and puts the keys on the element as `data-fn-keys`. |
| `overlay.ts` | The bar (Inspect, On screen, Language, Weblate), the hover outline and the string panel. It lives in a shadow root and its labels follow the browser (en/hu). |
| `backend.ts` | Stands in for `src/web/backend.ts`. Replays `replay.json`; in record mode it calls the real backend and keeps every answer. |
| `handlers.ts` | Stands in for `src/web/handlers.ts`. Translations come from Weblate and settings stay in memory. |
| `weblate.ts` | Weblate's address and the three things read from it: a language's file, the language list and string links. |
| `replay.json` | The recorded answers (generated, see below). |
| `clean-replay.mjs` | Cleans a recording before it goes into `replay.json`. |
| `capture.cjs`, `scenes.json` | Pictures for Weblate: walks the scenes, takes a picture of each and links it to the strings visible on it. Also records the replay. |
| `source-notes.mjs` | Writes "Used in: `File.jsx`" on each string in Weblate and lists keys missing from the English file. |

`vite.translator.config.mjs` swaps `src/web/backend.ts` and `src/web/handlers.ts` for the two
files here. Everything else is the browser build unchanged, so new screens and new strings come
with no work here.

## Build

```sh
VITE_WEBLATE_URL=https://contributor.fleshnote.org/ npm run build:translator   # → out/translator/
```

`VITE_WEBLATE_PROJECT` (default `fleshnote`) and `VITE_WEBLATE_COMPONENT` (default `desktop`)
name the Weblate project and component. With no `VITE_WEBLATE_URL` the build uses the shipped
locale files and has no Weblate links. The output is static and uses relative paths, so it can be
served from any folder (`/ide/`).

## Pictures and notes for Weblate (each release)

```sh
npm run translator:shots       # build, walk scenes.json, upload ~40 pictures linked to their strings
npm run translator:notes       # "Used in" notes on every string; out/translator-shots/missing-keys.json
```

Both use the Weblate account `fleshnote-bot`, whose API token is in
`%USERPROFILE%\.fleshnote\weblate-bot.token` (it may only manage screenshots and edit source strings in
the FleshNote project). A picture keeps its name, so a rerun replaces the old picture and its links.
`npm run translator:shots:dry` only captures, into `out/translator-shots/`.

A scene is a list of steps: `{"click": "label"}` (English label, as captured in English),
`{"clickKey": "i18n.key"}`, `{"clickLeaf": "exact text"}`, `{"close": true}` (the topmost dialog's close
button) or `{"js": "…"}`, each with an optional `wait` in ms. `after` steps leave the screen for the next
scene. `recordOnly` scenes run only when recording.

Keys the code uses with a default but that are missing from `en/translation.json` can't be translated.
`missing-keys.json` lists them with their defaults, so they can be added to the English file.

## Recording the replay

Do this when screens change enough that the replay looks wrong. Answers that were never recorded
come back as `{ success: true }`, and the screen keeps what it shows.

1. Start the browser backend on an empty folder:
   `FLESHNOTE_WEB_ROOT=<empty dir> FLESHNOTE_DEVICE_ID=translator-rec python backend/web_main.py --port 8100`
2. Run `npm run dev:translator:record`.
3. Run `electron src/translator/capture.cjs --record`. It walks the scenes against the real backend,
   then the writes (typing, a new chapter), and saves `out/translator-shots/replay.raw.json`.
   (By hand instead: open `http://localhost:5190/`, visit the screens, and click **Save recording** in the bar.)
4. Run `node src/translator/clean-replay.mjs out/translator-shots/replay.raw.json`. It maps the backend's
   folder to `/translator`, blanks the phone-pairing token, key and addresses, and writes
   `src/translator/replay.json`. It refuses if the folder is still in the output.

## Weblate component

- File format: **i18next JSON file v4**. File mask: `fleshnote-ide/src/renderer/src/locales/*/translation.json` (the repo root is one level up).
  Monolingual base: `fleshnote-ide/src/renderer/src/locales/en/translation.json`.
- Pushes to the `weblate` branch only. The owner merges.
- The overlay links strings as `translate/<project>/<component>/<lang>/?q=key:"<key>"`.

A new language shows up in the desktop app's menus only when it is added to `UI_LANGUAGES` in
`PickerSettingsModal.jsx` and to the `<select>` in `ProjectPicker.jsx`. Do that when its file is
merged.
