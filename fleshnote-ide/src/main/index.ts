import { app, shell, BrowserWindow, ipcMain, dialog, protocol, net } from 'electron'
import { basename, dirname, isAbsolute, join } from 'path'
import { pathToFileURL } from 'url'
import fs from 'fs'
import { electronApp, optimizer, is } from '@electron-toolkit/utils'
import icon from '../../resources/icon.png?asset'
import { spawn, ChildProcessWithoutNullStreams } from 'child_process'
import { createServer, AddressInfo } from 'net'
import { autoUpdater } from 'electron-updater'
import { assetPathFromUrl, dialogStartPath, isSafeExternalUrl } from './guards'
import { createPlatformAuth } from './platformAuth'

let pythonProcess: ChildProcessWithoutNullStreams | null = null
let backendStderr = ''
let backendPort = 8000
let backendUrl = `http://127.0.0.1:${backendPort}`
const globalConfigPath = join(app.getPath('userData'), 'fleshnote_config.json')

function isPortAvailable(port: number, host = '127.0.0.1'): Promise<boolean> {
  return new Promise((resolve) => {
    const server = createServer()
    server.unref()
    server.once('error', () => {
      resolve(false)
    })
    server.listen(port, host, () => {
      server.close(() => resolve(true))
    })
  })
}

async function findAvailablePort(preferredPort = 8000, host = '127.0.0.1'): Promise<number> {
  if (process.env.FLESHNOTE_PORT) {
    const envPort = parseInt(process.env.FLESHNOTE_PORT, 10)
    if (!isNaN(envPort) && envPort > 0) {
      if (await isPortAvailable(envPort, host)) {
        return envPort
      }
      console.warn(`FLESHNOTE_PORT (${envPort}) is busy, searching for an available port...`)
    }
  }

  // Try preferred port (default 8000) and consecutive ports in a small pool
  for (let port = preferredPort; port < preferredPort + 20; port++) {
    if (await isPortAvailable(port, host)) {
      return port
    }
  }

  // Fallback to any OS-assigned ephemeral port
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.unref()
    server.once('error', reject)
    server.listen(0, host, () => {
      const address = server.address() as AddressInfo
      const port = address.port
      server.close(() => resolve(port))
    })
  })
}

import crypto from 'crypto'

async function startPythonBackend() {
  backendPort = await findAvailablePort(8000)
  backendUrl = `http://127.0.0.1:${backendPort}`
  console.log(`Allocated backend port: ${backendPort}`)

  // Load or generate device ID
  const deviceJsonPath = join(app.getPath('userData'), 'device.json')
  let deviceId = ''
  try {
    if (fs.existsSync(deviceJsonPath)) {
      const data = JSON.parse(fs.readFileSync(deviceJsonPath, 'utf8'))
      deviceId = data.device_id
    }
  } catch (err) {
    console.error('Failed to read device.json:', err)
  }

  if (!deviceId) {
    deviceId = crypto.randomUUID()
    try {
      fs.writeFileSync(deviceJsonPath, JSON.stringify({ device_id: deviceId }, null, 2), 'utf8')
    } catch (err) {
      console.error('Failed to write device.json:', err)
    }
  }

  const env = {
    ...process.env,
    FLESHNOTE_DEVICE_ID: deviceId,
    FLESHNOTE_APP_VERSION: app.getVersion(),
    FLESHNOTE_PORT: String(backendPort)
  }

  if (app.isPackaged) {
    // In production, the backend binary is placed inside resources/backend-dist
    const isWin = process.platform === 'win32'
    const backendExeName = isWin ? 'backend.exe' : 'backend'
    const backendExe = join(process.resourcesPath, 'backend-dist', backendExeName)
    pythonProcess = spawn(backendExe, ['--port', String(backendPort)], { env, windowsHide: true })
  } else {
    // In development, run the python script from the virtual environment
    const isWinDev = process.platform === 'win32'
    const pythonExe = isWinDev
      ? join(__dirname, '../../backend/.venv/Scripts/python.exe')
      : join(__dirname, '../../backend/.venv/bin/python')
    const scriptPath = join(__dirname, '../../backend/main.py')
    pythonProcess = spawn(pythonExe, [scriptPath, '--port', String(backendPort)], { env, windowsHide: true })
  }

  pythonProcess.stdout.on('data', (data) => {
    const text = data.toString()
    console.log(`Backend: ${text}`)

    // Broadcast NLP download progress to all renderer windows
    if (text.includes('DOWNLOAD_PROGRESS:')) {
      const match = text.match(/DOWNLOAD_PROGRESS:\s*(\d+)/)
      if (match) {
        const progress = parseInt(match[1], 10)
        BrowserWindow.getAllWindows().forEach((win) => {
          win.webContents.send('language-download-progress', progress)
        })
      }
    }
  })

  pythonProcess.stderr.on('data', (data) => {
    const text = data.toString()
    backendStderr += text
    console.error(`Backend Error: ${text}`)
  })

  pythonProcess.on('exit', (code) => {
    if (code !== 0 && code !== null) {
      showBackendErrorWindow(
        `Backend process exited unexpectedly (code ${code})\n\n${backendStderr || 'No stderr output captured.'}`
      )
    }
  })
}

async function waitForBackend(timeoutMs = 30000) {
  console.log(`Waiting for Python backend to wake up on port ${backendPort}...`)
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const response = await net.fetch(`${backendUrl}/`)
      if (response.ok) {
        console.log(`Backend is online on port ${backendPort}.`)
        return
      }
    } catch (e: any) {
      console.log('Backend connection attempt failed:', e.message || e)
    }
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
  throw new Error(
    `Backend did not respond on port ${backendPort} within ${timeoutMs / 1000} seconds.\n\n` +
    (backendStderr || 'No stderr output captured.')
  )
}

function showBackendErrorWindow(details: string) {
  const errWin = new BrowserWindow({
    width: 640,
    height: 460,
    title: 'FleshNote — Backend Error',
    show: false,
    autoHideMenuBar: true,
    webPreferences: { sandbox: false }
  })

  const escaped = details.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  const html = `<!DOCTYPE html>
<html>
<head>
<meta charset="UTF-8">
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body { font-family: system-ui, sans-serif; background: #12121f; color: #e0e0e0; padding: 24px; display: flex; flex-direction: column; height: 100vh; }
  h2 { color: #ff6b6b; font-size: 16px; margin-bottom: 8px; }
  p { color: #999; font-size: 12px; margin-bottom: 12px; line-height: 1.5; }
  textarea { flex: 1; width: 100%; background: #0a0a16; color: #d0d0e0; border: 1px solid #333; border-radius: 6px; padding: 12px; font-family: 'Consolas', monospace; font-size: 11px; resize: none; outline: none; }
  button { margin-top: 12px; padding: 8px 20px; background: #e94560; color: white; border: none; border-radius: 6px; cursor: pointer; font-size: 13px; align-self: flex-start; transition: background 0.15s; }
  button:hover { background: #c73652; }
</style>
</head>
<body>
<h2>⚠ Backend Failed to Start</h2>
<p>FleshNote's backend process crashed or timed out. Copy the error log below and report it.</p>
<textarea readonly>${escaped}</textarea>
<button onclick="navigator.clipboard.writeText(document.querySelector('textarea').value).then(() => this.textContent = '✓ Copied!')">Copy to Clipboard</button>
</body>
</html>`

  errWin.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`)
  errWin.once('ready-to-show', () => errWin.show())
}

// ── Helper: POST to backend ──────────────────────────────────────────────────

async function backendPost(path: string, body: object) {
  const response = await net.fetch(`${backendUrl}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  })
  const data = await response.json()
  if (!response.ok) throw new Error(data.detail || `Backend error: ${path}`)
  return data
}

async function backendGet(path: string) {
  const response = await net.fetch(`${backendUrl}${path}`, {
    method: 'GET',
    headers: { 'Content-Type': 'application/json' }
  })
  const data = await response.json()
  if (!response.ok) throw new Error(data.detail || `Backend error: ${path}`)
  return data
}

function addWordToSpellcheckDictionary(session: Electron.Session, word: string): void {
  try {
    if (typeof word !== 'string' || !word.trim()) return
    session.addWordToSpellCheckerDictionary(word.trim().toLowerCase())
  } catch (err) {
    console.warn('Failed to add word to spellcheck dictionary:', word, err)
  }
}

function seedSpellcheckDictionary(session: Electron.Session, words: unknown): void {
  if (!Array.isArray(words)) return
  for (const word of words) {
    if (typeof word === 'string') addWordToSpellcheckDictionary(session, word)
  }
}

// ── Splash ─────────────────────────────────────────────────────────────────
// The main window isn't created until the Python backend answers (can be 5–10s),
// so without this the app is a black void on launch. This frameless card pops up
// instantly at app-ready and is destroyed the moment the real window can show.

let splashWindow: BrowserWindow | null = null

function createSplashWindow(): void {
  splashWindow = new BrowserWindow({
    width: 480,
    height: 340,
    frame: false,
    transparent: true,
    resizable: false,
    movable: false,
    center: true,
    skipTaskbar: true,
    alwaysOnTop: true,
    show: false,
    webPreferences: { sandbox: false }
  })

  const version = '2.0'
  const html = `<!DOCTYPE html>
<html>
<head>
<meta charset="UTF-8">
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body { width: 100%; height: 100%; background: transparent; overflow: hidden; }
  body { display: flex; align-items: center; justify-content: center; -webkit-user-select: none; user-select: none; }
  .card {
    width: 400px; padding: 30px 34px 26px;
    background: #1a1c22; border: 1px solid #2a2d37; border-radius: 0;
    box-shadow: 0 20px 60px rgba(0,0,0,0.55);
    display: flex; flex-direction: column; align-items: center;
    animation: rise .35s ease both;
  }
  @keyframes rise { from { opacity: 0; transform: translateY(8px); } to { opacity: 1; transform: none; } }
  .logo { height: 60px; margin-bottom: 16px; filter: drop-shadow(0 3px 10px rgba(212,168,71,0.25)); }
  .name {
    font-family: system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
    font-size: 28px;
    font-weight: 700;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    color: #e8e6e1;
    display: flex;
    gap: 0.28em;
  }
  .ver { margin-top: 6px; font-family: Consolas, monospace; font-size: 11px; letter-spacing: .08em; color: #6b6860; }
  .slogan { margin-top: 14px; font-family: Georgia, serif; font-style: italic; font-size: 13.5px; color: #9b978f; }
  .track { margin-top: 26px; width: 100%; height: 4px; background: #23262f; border-radius: 0; overflow: hidden; }
  .fill { height: 100%; width: 42%; border-radius: 0;
    background: linear-gradient(90deg, rgba(212,160,82,0) 0%, #d4a052 50%, rgba(212,160,82,0) 100%);
    animation: sweep 1.3s ease-in-out infinite; }
  @keyframes sweep { 0% { transform: translateX(-110%); } 100% { transform: translateX(250%); } }
  .status { margin-top: 14px; height: 14px; font-family: Consolas, monospace; font-size: 11px; letter-spacing: .04em; color: #d4a052; }
  .hint { margin-top: 5px; height: 12px; font-family: Consolas, monospace; font-size: 10px; letter-spacing: .04em; color: #55524b; }
</style>
</head>
<body>
  <div class="card">
    <svg class="logo" viewBox="0 0 357 411" fill="none" xmlns="http://www.w3.org/2000/svg">
      <path d="M141.5 10C145.021 10 189.687 30.6595 226 74.6045V348.703C199.086 380.786 165.921 396 141.5 396C93 396 10 336 10 203C10 69.5 135.5 9.99995 141.5 10Z" stroke="#D4A847" stroke-width="20" stroke-linejoin="round"/>
      <line x1="31.9289" y1="311.929" x2="222.929" y2="120.929" stroke="#D4A847" stroke-width="20"/>
      <path d="M225.929 303L36 113.071" stroke="#D4A847" stroke-width="20"/>
      <line x1="162.536" y1="188.464" x2="223.536" y2="249.464" stroke="#D4A847" stroke-width="10"/>
      <line x1="190.536" y1="162.464" x2="223.536" y2="195.464" stroke="#D4A847" stroke-width="10"/>
      <line x1="112.071" y1="337.071" x2="46.0711" y2="403.071" stroke="#D4A847" stroke-width="20"/>
      <line x1="110.999" y1="87.1413" x2="46.9289" y2="23.0711" stroke="#D4A847" stroke-width="20"/>
      <path d="M226 9.92188C226.73 10.2521 227.594 10.6614 228.587 11.1592C232.245 12.993 237.331 15.8369 243.365 19.7324C255.437 27.525 271.055 39.361 286.484 55.4111C317.326 87.4942 347 135.926 347 202.554C347 338.414 267.632 395.467 226 395.922V9.92188Z" stroke="#D4A847" stroke-width="20" stroke-linejoin="bevel"/>
      <line x1="210.071" y1="280.929" x2="293.071" y2="363.929" stroke="#D4A847" stroke-width="20"/>
    </svg>
    <div class="name"><span>FLESH</span><span>NOTE</span></div>
    <div class="ver">v${version}</div>
    <div class="slogan">Write first. Note second.</div>
    <div class="track"><div class="fill"></div></div>
    <div class="status" id="flavor">Starting up…</div>
    <div class="hint" id="hint">Sharpening the quills…</div>
  </div>
  <script>
    var hints = ["Stretching fingers...","Warming the keyboard...","Worlding the builders...","Shelving the ideas...","Connecting twists","Outlining side characters...","Plotting betrayal","Comparing power levels","Daydreaming about that one cool scene...","Refining dialouge...","Ignoring plotholes...","Rewriting the rewrite...","Counting the words...","Checking for typos...","Drinking energy drink...","Looking for the perfect background song...","Waiting for inspiration...","Debugging the plot holes...","Forgetting eye colors...","Contemplating pacing..."];
    var i = 0; var el = document.getElementById('hint');
    setInterval(function () { i = (i + 1) % hints.length; if (el) el.textContent = hints[i]; }, 2200);
  </script>
</body>
</html>`

  splashWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`)
  splashWindow.once('ready-to-show', () => splashWindow?.show())

  // Safety net: never let the splash outlive startup, even if something stalls.
  setTimeout(destroySplash, 40000)
}

function setSplashPhase(text: string): void {
  if (!splashWindow || splashWindow.isDestroyed()) return
  splashWindow.webContents
    .executeJavaScript(`(() => { const el = document.getElementById('flavor'); if (el) el.textContent = ${JSON.stringify(text)}; })()`)
    .catch(() => {})
}

function destroySplash(): void {
  if (splashWindow) {
    try { splashWindow.destroy() } catch { /* already gone */ }
    splashWindow = null
  }
}

// ── Window ───────────────────────────────────────────────────────────────────

let mainWindowRef: BrowserWindow | null = null
let platformAuth: ReturnType<typeof createPlatformAuth> | null = null
// Close handshake (see createWindow): webContents id → finish the close.
const CLOSE_GRACE_MS = 3000
const closeWaiters = new Map<number, () => void>()
let appQuitting = false
app.on('before-quit', () => {
  appQuitting = true
  platformAuth?.cancelLogin()
})
ipcMain.on('app:close-ready', (event) => closeWaiters.get(event.sender.id)?.())

// Pentimento crash backup: writing ops the backend hasn't confirmed yet, kept on disk
// so a crash or a killed process loses about a second of the writing record.
// Written whole each time (temp file + rename, so a kill mid-write can't corrupt it).
const pentimentoStashPath = join(app.getPath('userData'), 'pentimento-stash.json')
ipcMain.on('pentimento:stash-write', (_event, json) => {
  try {
    if (typeof json !== 'string' || json.length > 5_000_000) return
    if (json === '{}') {
      if (fs.existsSync(pentimentoStashPath)) fs.unlinkSync(pentimentoStashPath)
      return
    }
    fs.writeFileSync(pentimentoStashPath + '.tmp', json)
    fs.renameSync(pentimentoStashPath + '.tmp', pentimentoStashPath)
  } catch (err) {
    console.error('Pentimento stash write failed:', err)
  }
})
ipcMain.handle('pentimento:stash-read', () => {
  try {
    return JSON.parse(fs.readFileSync(pentimentoStashPath, 'utf-8'))
  } catch {
    return {}
  }
})

function createWindow(): void {
  const mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    show: false,
    frame: false,
    autoHideMenuBar: true,
    ...(process.platform === 'linux' ? { icon } : {}),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false
    }
  })

  mainWindowRef = mainWindow
  mainWindow.on('closed', () => { if (mainWindowRef === mainWindow) mainWindowRef = null })

  // The backend is killed as soon as the last window closes, so give the renderer a
  // moment to save the open chapter and seal its writing session first.
  let closeReady = false
  mainWindow.on('close', (event) => {
    const wc = mainWindow.webContents
    if (closeReady || wc.isDestroyed() || wc.isCrashed()) return
    event.preventDefault()
    if (closeWaiters.has(wc.id)) return
    const finish = (): void => {
      if (!closeWaiters.has(wc.id)) return
      closeWaiters.delete(wc.id)
      closeReady = true
      if (appQuitting) app.quit()
      else if (!mainWindow.isDestroyed()) mainWindow.close()
    }
    closeWaiters.set(wc.id, finish)
    setTimeout(finish, CLOSE_GRACE_MS)
    wc.send('app:before-close')
  })
  mainWindow.on('ready-to-show', () => {
    mainWindow.show()
    destroySplash()
  })

  mainWindow.webContents.setWindowOpenHandler((details) => {
    if (isSafeExternalUrl(details.url)) shell.openExternal(details.url)
    return { action: 'deny' }
  })

  if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
    mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

// ── Global Config ────────────────────────────────────────────────────────────

const DEFAULT_HOTKEYS = {
  synonym_lookup: 'Alt+s',
  search: 'Ctrl+f',
  book_search: 'Ctrl+Shift+f',
  todo_marker: 'Alt+t',
  janitor_open: 'Alt+j',
  janitor_accept: 'y',
  janitor_dismiss: 'n',
  entity_palette: 'Alt+e',
  quick_note_popup: 'Alt+q',
  focus_normal: 'Alt+f',
}

function getGlobalConfig() {
  let config: any = { workspacePath: null }
  if (fs.existsSync(globalConfigPath)) {
    config = JSON.parse(fs.readFileSync(globalConfigPath, 'utf-8'))
  }
  // Ensure hotkeys always have defaults backfilled
  config.hotkeys = { ...DEFAULT_HOTKEYS, ...(config.hotkeys || {}) }
  return config
}

function updateGlobalConfig(newConfig) {
  const current = getGlobalConfig()
  const updated = { ...current, ...newConfig }
  fs.writeFileSync(globalConfigPath, JSON.stringify(updated, null, 2))
  return updated
}

// ── Custom Protocol for Asset Images ────────────────────────────────────────
// Registers fleshnote-asset:// so the renderer can load images from project dirs.
// Usage: fleshnote-asset://load/C:/stories/myproject/assets/img_abc123.png
// We use "load" as a dummy host so Windows drive letters (C:) don't get
// mangled by Chromium's URL parser (it eats the colon thinking it's host:port).
protocol.registerSchemesAsPrivileged([
  { scheme: 'fleshnote-asset', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }
])

// ── Updates ──────────────────────────────────────────────────────────────────
// Stable and beta builds come from GitHub releases. With "Download unstable builds" on,
// the app looks in the nightly folder first and still takes a stable release from GitHub
// when the folder has nothing newer. Nightlies stay out of GitHub's release list: the
// updater offers any pre-release tag there to everyone on a beta.
const GITHUB_FEED = { provider: 'github', owner: 'ArtFacility', repo: 'FleshNote' } as const
const NIGHTLY_FEED_URL =
  process.env.FLESHNOTE_NIGHTLY_FEED || 'https://ams1.vultrobjects.com/downloads-apps/fleshnote/nightly/'

let feedIsNightly = false
let updateCheckQueue: Promise<unknown> = Promise.resolve()

async function checkForUpdatesOnFeeds(): Promise<void> {
  if (getGlobalConfig().nightly_updates) {
    feedIsNightly = true
    autoUpdater.setFeedURL({ provider: 'generic', url: NIGHTLY_FEED_URL })
    try {
      const result = await autoUpdater.checkForUpdates()
      if (result?.isUpdateAvailable) return
    } catch (err) {
      console.error('Failed to check the nightly folder:', err)
    }
  }
  feedIsNightly = false
  // With pre-releases allowed, the updater wants a tag on the install's own channel, and
  // GitHub has no nightly tags. A nightly only ever looks for a stable release here.
  if (app.getVersion().includes('-nightly.')) autoUpdater.allowPrerelease = false
  autoUpdater.setFeedURL(GITHUB_FEED)
  await autoUpdater.checkForUpdates()
}

// One at a time: changing the setting mid-check would otherwise swap the feed under it.
function queueUpdateCheck(): Promise<unknown> {
  updateCheckQueue = updateCheckQueue
    .then(checkForUpdatesOnFeeds)
    .catch((err) => console.error('Failed to check for updates:', err))
  return updateCheckQueue
}

// For installs that can't update themselves (deb, snap).
function manualDownloadUrl(version: string): string {
  return feedIsNightly
    ? new URL(`fleshnote-ide_${version}_amd64.deb`, NIGHTLY_FEED_URL).toString()
    : 'https://github.com/ArtFacility/FleshNote/releases/latest'
}

// ── File dialogs ─────────────────────────────────────────────────────────────
// Electron opens a dialog in Downloads unless told otherwise, and the OS no longer
// remembers the last folder, so the app does.
function withStart<T extends { defaultPath?: string }>(opts: T): T {
  const defaultPath = dialogStartPath(opts.defaultPath, getGlobalConfig().last_dialog_folder, { isAbsolute, join })
  return defaultPath ? { ...opts, defaultPath } : opts
}

function rememberFolder(folder: string): void {
  try {
    updateGlobalConfig({ last_dialog_folder: folder })
  } catch {
    // Only a convenience: the dialog's answer still stands.
  }
}

async function openDialog(...args: [BrowserWindow, Electron.OpenDialogOptions] | [Electron.OpenDialogOptions]) {
  const opts = withStart(args[args.length - 1] as Electron.OpenDialogOptions)
  const result = args.length === 2 ? await dialog.showOpenDialog(args[0], opts) : await dialog.showOpenDialog(opts)
  const first = result.filePaths[0]
  if (!result.canceled && first) rememberFolder(opts.properties?.includes('openDirectory') ? first : dirname(first))
  return result
}

async function saveDialog(...args: [BrowserWindow, Electron.SaveDialogOptions] | [Electron.SaveDialogOptions]) {
  const opts = withStart(args[args.length - 1] as Electron.SaveDialogOptions)
  const result = args.length === 2 ? await dialog.showSaveDialog(args[0], opts) : await dialog.showSaveDialog(opts)
  if (!result.canceled && result.filePath) rememberFolder(dirname(result.filePath))
  return result
}

// ── Opening review files ─────────────────────────────────────────────────────
// Double-clicking a .flreview file launches FleshNote with its path (or, on
// macOS, sends 'open-file'). Only one FleshNote runs at a time: a second launch
// hands its file to the running window and quits.
const gotSingleInstanceLock = app.requestSingleInstanceLock()
if (!gotSingleInstanceLock) app.quit()

function findLaunchFile(argv: string[]): string | null {
  return argv.find((a) => /\.flreview$/i.test(a) && fs.existsSync(a)) || null
}

// The renderer asks for this once it has mounted ('api:takeLaunchFile') and
// again whenever 'launch-file' tells it a new one arrived.
let pendingLaunchFile: string | null = findLaunchFile(process.argv)

function deliverLaunchFile(file: string | null): void {
  if (file) pendingLaunchFile = file
  const win = mainWindowRef
  if (!win) return
  if (win.isMinimized()) win.restore()
  win.focus()
  if (file) win.webContents.send('launch-file')
}

app.on('second-instance', (_event, argv) => deliverLaunchFile(findLaunchFile(argv)))
app.on('open-file', (event, file) => {
  event.preventDefault()
  deliverLaunchFile(file)
})

// ── App Ready ────────────────────────────────────────────────────────────────

app.whenReady().then(async () => {
  if (!gotSingleInstanceLock) return
  // Instant visual feedback while the backend boots (createWindow waits on it below).
  createSplashWindow()

  // Handle fleshnote-asset://load/C:/path/to/file.png requests
  protocol.handle('fleshnote-asset', (request) => {
    const filePath = assetPathFromUrl(request.url)
    if (!filePath) return new Response('Not found', { status: 404 })
    return net.fetch(pathToFileURL(filePath).toString())
  })

  setSplashPhase('Waking the backend…')
  startPythonBackend()
  try {
    await waitForBackend()
  } catch (err: any) {
    destroySplash()
    showBackendErrorWindow(err.message)
    return
  }
  setSplashPhase('Loading your workspace…')
  electronApp.setAppUserModelId('com.artfacility.fleshnote')

  const auth = createPlatformAuth({
    getAppVersion: () => app.getVersion(),
    userDataPath: app.getPath('userData'),
    backendPost
  })
  platformAuth = auth

  // ── Platform (app.fleshnote.org) ───────────────────
  ipcMain.handle('platform:getStatus', () => auth.getStatus())
  ipcMain.handle('platform:login', (event) =>
    auth.login(BrowserWindow.fromWebContents(event.sender) || mainWindowRef)
  )
  ipcMain.handle('platform:cancelLogin', () => auth.cancelLogin())
  ipcMain.handle('platform:logout', () => auth.logout())
  ipcMain.handle('platform:listWorks', () => auth.listWorks())
  ipcMain.handle('platform:getWork', (_event, workId) => auth.getWork(workId))
  ipcMain.handle('platform:createWork', (_event, payload) => auth.createWork(payload))
  ipcMain.handle('platform:listProofs', () => auth.listProofs())
  ipcMain.handle('platform:updateProof', (_event, payload) => auth.updateProof(payload))
  ipcMain.handle('platform:deleteProof', (_event, proofId) => auth.deleteProof(proofId))
  ipcMain.handle('platform:publishFlptm', (_event, payload) => auth.publishFlptm(payload))
  ipcMain.handle('platform:publishChapters', (_event, payload) => auth.publishChapters(payload))
  ipcMain.handle('platform:listReviewProjects', () => auth.listReviewProjects())
  ipcMain.handle('platform:sendReview', (_event, payload) => auth.sendReviewToPlatform(payload))
  ipcMain.handle('platform:pullFeedback', (_event, payload) => auth.pullPlatformFeedback(payload))
  ipcMain.handle('platform:openUrl', async (_event, url) => {
    if (typeof url === 'string' && url.startsWith(auth.baseUrl) && isSafeExternalUrl(url)) {
      try {
        if (new URL(url).origin === new URL(auth.baseUrl).origin) {
          await shell.openExternal(url)
          return true
        }
      } catch {
        return false
      }
    }
    return false
  })

  // ── Global Config ──────────────────────────────────
  ipcMain.handle('api:getGlobalConfig', () => getGlobalConfig())
  ipcMain.handle('api:updateGlobalConfig', (_event, conf) => updateGlobalConfig(conf))

  // ── Translations ───────────────────────────────────
  ipcMain.handle('api:loadTranslations', async (_event, lang) => {
    try {
      let localePath = join(__dirname, '../../src/renderer/src/locales', `${lang}`, 'translation.json')
      if (app.isPackaged) {
        localePath = join(process.resourcesPath, 'locales', `${lang}`, 'translation.json')
      }
      if (fs.existsSync(localePath)) {
        return JSON.parse(fs.readFileSync(localePath, 'utf-8'))
      }
      console.warn(`Translation file not found at: ${localePath}`)
      return {}
    } catch (e) {
      console.error('Failed to load translations:', e)
      return {}
    }
  })

  // ── Dialogs ────────────────────────────────────────
  ipcMain.handle('dialog:selectFolder', async () => {
    const { canceled, filePaths } = await openDialog({
      properties: ['openDirectory'],
      title: 'Select FleshNote Workspace'
    })
    if (canceled) return null
    return filePaths[0]
  })

  // Capture a rectangle of the live page (a rendered showcase card) to a PNG file.
  ipcMain.handle('pentimento:captureShowcase', async (event, payload) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    if (!win) return { saved: false }
    const r = payload?.rect || {}
    const rect = {
      x: Math.round(r.x || 0), y: Math.round(r.y || 0),
      width: Math.round(r.width || 0), height: Math.round(r.height || 0)
    }
    if (rect.width <= 0 || rect.height <= 0) return { saved: false }
    const image = await win.webContents.capturePage(rect)
    const { canceled, filePath } = await saveDialog(win, {
      title: 'Save Showcase',
      defaultPath: payload?.defaultName || 'fleshnote-showcase.png',
      filters: [{ name: 'PNG Image', extensions: ['png'] }]
    })
    if (canceled || !filePath) return { saved: false }
    fs.writeFileSync(filePath, image.toPNG())
    return { saved: true, path: filePath }
  })

  // Several files at once (manuscript import: one file per chapter)
  ipcMain.handle('dialog:openFiles', async (_event, filters) => {
    const { canceled, filePaths } = await openDialog({
      properties: ['openFile', 'multiSelections'],
      title: 'Select Files to Import',
      filters: filters || [
        { name: 'Manuscripts', extensions: ['txt', 'md', 'docx'] },
        { name: 'All Files', extensions: ['*'] }
      ]
    })
    if (canceled) return []
    return filePaths
  })

  // A sketchboard file (JSON Canvas or SVG): saved as the text it is given,
  // or picked and read back as text.
  ipcMain.handle('dialog:saveBoardFile', async (event, payload) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    const opts = {
      title: 'Export board',
      defaultPath: payload?.defaultName || 'board',
      filters: payload?.filters || []
    }
    const { canceled, filePath } = win
      ? await saveDialog(win, opts)
      : await saveDialog(opts)
    if (canceled || !filePath) return { saved: false }
    fs.writeFileSync(filePath, String(payload?.content ?? ''), 'utf8')
    return { saved: true, path: filePath }
  })

  ipcMain.handle('dialog:openBoardFile', async (event, filters) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    const opts = {
      properties: ['openFile'] as Array<'openFile'>,
      title: 'Import a board',
      filters: filters || []
    }
    const { canceled, filePaths } = win
      ? await openDialog(win, opts)
      : await openDialog(opts)
    if (canceled || !filePaths[0]) return null
    if (fs.statSync(filePaths[0]).size > 20 * 1024 * 1024) return null
    return { name: filePaths[0].split(/[\\/]/).pop(), content: fs.readFileSync(filePaths[0], 'utf8') }
  })

  ipcMain.handle('dialog:openFile', async (_event, filters) => {
    const { canceled, filePaths } = await openDialog({
      properties: ['openFile'],
      title: 'Select File to Import',
      filters: filters || [
        { name: 'Manuscripts', extensions: ['txt', 'md', 'docx'] },
        { name: 'All Files', extensions: ['*'] }
      ]
    })
    if (canceled) return null
    return filePaths[0]
  })

  // ── Window Controls ────────────────────────────────
  ipcMain.handle('window:minimize', (event) => {
    BrowserWindow.fromWebContents(event.sender)?.minimize()
  })
  ipcMain.handle('window:maximize', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    if (win?.isMaximized()) win.unmaximize()
    else win?.maximize()
  })
  ipcMain.handle('window:close', (event) => {
    BrowserWindow.fromWebContents(event.sender)?.close()
  })

  // ── Project Management (existing) ──────────────────
  ipcMain.handle('api:getProjects', async (_event, workspacePath) => {
    try {
      return await backendPost('/api/projects', { workspace_path: workspacePath })
    } catch (error) {
      console.error('Failed to fetch projects:', error)
      return { projects: [] }
    }
  })

  ipcMain.handle('api:getTutorialPath', async () => {
    let sourcePath = join(__dirname, '../../backend/Tutorial')
    if (app.isPackaged) {
      sourcePath = join(process.resourcesPath, 'Tutorial')
    }
    const userDataTutorial = join(app.getPath('userData'), 'Tutorial')
    // Always ensure the tutorial exists in the user's writable data directory.
    if (!fs.existsSync(userDataTutorial)) {
      try {
        fs.cpSync(sourcePath, userDataTutorial, { recursive: true })
      } catch (err) {
        console.error('Failed to copy tutorial to userData:', err)
        return sourcePath // fallback to read-only, though it might fail
      }
    }
    // The bundled Tutorial is already a 2.0 project, but a copy left behind by
    // a 1.x install is still a 1.x project: bring it to the current schema
    // before it opens (backup and rollback as for any project).
    if (!fs.existsSync(join(userDataTutorial, 'fleshnote_project.json'))) {
      await backendPost('/api/project/migrate', { project_path: userDataTutorial })
    }
    return userDataTutorial
  })

  ipcMain.handle('api:initProject', async (_event, payload) => {
    return await backendPost('/api/project/init', payload)
  })

  ipcMain.handle('api:loadProject', async (event, projectPath) => {
    const result = await backendPost('/api/project/load', { project_path: projectPath })
    seedSpellcheckDictionary(event.sender.session, result?.config?.spellcheck_ignore_list)
    return result
  })

  ipcMain.handle('api:migrateProject', async (_event, projectPath) => {
    return await backendPost('/api/project/migrate', { project_path: projectPath })
  })

  ipcMain.handle('api:modernizeProjects', async (_event, workspacePath) => {
    return await backendPost('/api/projects/modernize', { workspace_path: workspacePath })
  })

  // Share a project as a single-file .flnote ZIP (save dialog -> backend zips).
  ipcMain.handle('api:exportFlnote', async (event, payload) => {
    try {
      const win = BrowserWindow.fromWebContents(event.sender)
      if (!win) return { status: 'error', message: 'No window' }
      const { canceled, filePath } = await saveDialog(win, {
        title: 'Export Project (.flnote)',
        defaultPath: `${payload?.defaultName || 'Project'}.flnote`,
        filters: [{ name: 'FleshNote Project', extensions: ['flnote'] }]
      })
      if (canceled || !filePath) return { status: 'cancelled' }
      return await backendPost('/api/project/export-flnote', {
        project_path: payload.project_path,
        dest_path: filePath
      })
    } catch (err: any) {
      console.error('Export .flnote failed:', err)
      return { status: 'error', message: err.message }
    }
  })

  // Export the project as a folder tree (Obsidian markdown / plain text).
  ipcMain.handle('api:exportVault', async (event, payload) => {
    try {
      const win = BrowserWindow.fromWebContents(event.sender)
      if (!win) return { status: 'error', message: 'No window' }
      const { canceled, filePaths } = await openDialog(win, {
        title: payload?.fmt === 'txt' ? 'Export Project (Plain Text)' : 'Export Project (Obsidian Vault)',
        defaultPath: payload?.defaultName || undefined,
        properties: ['openDirectory', 'createDirectory'],
        buttonLabel: 'Export Here'
      })
      if (canceled || !filePaths[0]) return { status: 'cancelled' }
      return await backendPost('/api/project/export-vault', {
        project_path: payload.project_path,
        dest_dir: filePaths[0],
        fmt: payload.fmt || 'obsidian'
      })
    } catch (err: any) {
      console.error('Export vault failed:', err)
      return { status: 'error', message: err.message }
    }
  })

  // Import a shared .flnote ZIP (open dialog -> backend validates + extracts).
  ipcMain.handle('api:importFlnote', async (_event, payload) => {
    try {
      let zipPath = payload?.zip_path
      if (!zipPath) {
        const { canceled, filePaths } = await openDialog({
          properties: ['openFile'],
          title: 'Open FleshNote Project File',
          filters: [{ name: 'FleshNote Project', extensions: ['flnote'] }]
        })
        if (canceled || !filePaths[0]) return { status: 'cancelled' }
        zipPath = filePaths[0]
      }
      return await backendPost('/api/project/import-flnote', {
        zip_path: zipPath,
        workspace_path: payload.workspace_path
      })
    } catch (err: any) {
      console.error('Import .flnote failed:', err)
      return { status: 'error', message: err.message }
    }
  })

  // ── Reviews (.flreview) ──────────────────────────────
  // A reviewer's notes live in a working copy under userData/reviews; the file
  // they were sent is never written to.
  const reviewStore = join(app.getPath('userData'), 'reviews')
  const safeFileName = (name: string) => (name || 'Review').replace(/[\\/:*?"<>|]+/g, ' ').trim().slice(0, 120) || 'Review'

  ipcMain.handle('api:takeLaunchFile', () => {
    const file = pendingLaunchFile
    pendingLaunchFile = null
    return file
  })

  ipcMain.handle('api:exportReviewPackage', async (event, payload) => {
    try {
      const win = BrowserWindow.fromWebContents(event.sender)
      if (!win) return { status: 'error', message: 'No window' }
      const { canceled, filePath } = await saveDialog(win, {
        title: 'Save review copy',
        defaultPath: join(app.getPath('documents'), `${safeFileName(payload?.defaultName)}.flreview`),
        filters: [{ name: 'FleshNote Review', extensions: ['flreview'] }]
      })
      if (canceled || !filePath) return { status: 'cancelled' }
      return await backendPost('/api/review/export', {
        project_path: payload.project_path,
        dest_path: filePath,
        scope: payload.scope || {},
        reviewer_label: payload.reviewer_label || '',
        author_label: payload.author_label || '',
        message: payload.message || '',
        expires_days: payload.expires_days || 0
      })
    } catch (err: any) {
      console.error('Export review package failed:', err)
      return { status: 'error', message: err.message }
    }
  })

  // Read a review file without starting a review (to see who it is from and which project it belongs to)
  ipcMain.handle('api:openReviewPackage', async (_event, payload) => {
    try {
      return await backendPost('/api/review/open', { path: payload.path })
    } catch (err: any) {
      return { status: 'error', message: err.message }
    }
  })

  // Start (or resume) reviewing a file: copies it into the review store
  ipcMain.handle('api:startReview', async (event, payload) => {
    try {
      let file = payload?.path
      if (!file) {
        const win = BrowserWindow.fromWebContents(event.sender)
        const opts = {
          properties: ['openFile'] as Array<'openFile'>,
          title: 'Open a review file',
          filters: [{ name: 'FleshNote Review', extensions: ['flreview'] }]
        }
        const { canceled, filePaths } = win ? await openDialog(win, opts) : await openDialog(opts)
        if (canceled || !filePaths[0]) return { status: 'cancelled' }
        file = filePaths[0]
      }
      return await backendPost('/api/review/start', { path: file, store_dir: reviewStore })
    } catch (err: any) {
      console.error('Start review failed:', err)
      return { status: 'error', message: err.message }
    }
  })

  ipcMain.handle('api:listReviews', async () => {
    try {
      return await backendPost('/api/review/list', { store_dir: reviewStore })
    } catch (err: any) {
      return { status: 'error', message: err.message, reviews: [] }
    }
  })

  ipcMain.handle('api:saveReviewPackage', async (_event, payload) => {
    try {
      return await backendPost('/api/review/save', { path: payload.path, package: payload.package, store_dir: reviewStore })
    } catch (err: any) {
      return { status: 'error', message: err.message }
    }
  })

  // The reviewer is done: save the copy that goes back to the author
  ipcMain.handle('api:finishReview', async (event, payload) => {
    try {
      const win = BrowserWindow.fromWebContents(event.sender)
      if (!win) return { status: 'error', message: 'No window' }
      const { canceled, filePath } = await saveDialog(win, {
        title: 'Save your review for the author',
        defaultPath: join(app.getPath('documents'), `${safeFileName(payload?.defaultName)}.flreview`),
        filters: [{ name: 'FleshNote Review', extensions: ['flreview'] }]
      })
      if (canceled || !filePath) return { status: 'cancelled' }
      return await backendPost('/api/review/finish', { path: payload.path, dest_path: filePath, store_dir: reviewStore })
    } catch (err: any) {
      return { status: 'error', message: err.message }
    }
  })

  ipcMain.handle('api:discardReview', async (_event, payload) => {
    try {
      return await backendPost('/api/review/discard', { path: payload.path, store_dir: reviewStore })
    } catch (err: any) {
      return { status: 'error', message: err.message }
    }
  })

  // Author side: bring returned review files into a project
  ipcMain.handle('api:importReviews', async (event, payload) => {
    try {
      let files: string[] = payload?.paths || []
      if (!files.length) {
        const win = BrowserWindow.fromWebContents(event.sender)
        const opts = {
          properties: ['openFile', 'multiSelections'] as Array<'openFile' | 'multiSelections'>,
          title: 'Import reviews',
          filters: [{ name: 'FleshNote Review / Feedback', extensions: ['flreview', 'json'] }]
        }
        const { canceled, filePaths } = win ? await openDialog(win, opts) : await openDialog(opts)
        if (canceled || !filePaths.length) return { status: 'cancelled' }
        files = filePaths
      }
      return await backendPost('/api/review/import', { project_path: payload.project_path, package_paths: files })
    } catch (err: any) {
      return { status: 'error', message: err.message }
    }
  })

  ipcMain.handle('api:pickReviewFiles', async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    const opts = {
      properties: ['openFile', 'multiSelections'] as Array<'openFile' | 'multiSelections'>,
      title: 'Choose review files',
      filters: [{ name: 'FleshNote Review / Feedback', extensions: ['flreview', 'json'] }]
    }
    const { canceled, filePaths } = win ? await openDialog(win, opts) : await openDialog(opts)
    if (canceled || !filePaths.length) return { status: 'cancelled' }
    return { status: 'ok', paths: filePaths }
  })

  ipcMain.handle('api:reviewNotes', async (_event, payload) => backendPost('/api/review/notes', payload))
  ipcMain.handle('api:reviewCopies', async (_event, payload) => backendPost('/api/review/copies', payload))
  ipcMain.handle('api:revokeReviewCopy', async (_event, payload) => backendPost('/api/review/copy/revoke', payload))
  ipcMain.handle('api:setReviewNoteStatus', async (_event, payload) => backendPost('/api/review/note/status', payload))
  ipcMain.handle('api:deleteReceivedReview', async (_event, payload) => backendPost('/api/review/received/delete', payload))

  ipcMain.handle('api:syncPreview', async (_event, payload) => {
    return await backendPost('/api/project/sync/preview', payload)
  })

  ipcMain.handle('api:syncApply', async (_event, payload) => {
    return await backendPost('/api/project/sync/apply', payload)
  })

  ipcMain.handle('api:remoteSyncStart', async (_event, payload) => {
    return await backendPost('/api/project/remote-sync/start', payload)
  })

  ipcMain.handle('api:cloneSendStart', async (_event, payload) => {
    return await backendPost('/api/project/remote-sync/clone-send/start', payload)
  })

  ipcMain.handle('api:cloneReceiveStart', async (_event, payload) => {
    return await backendPost('/api/project/remote-sync/clone-receive/start', payload)
  })

  ipcMain.handle('api:remoteSyncStatus', async (_event, payload) => {
    return await backendPost('/api/project/remote-sync/status', payload)
  })

  ipcMain.handle('api:remoteSyncPreview', async (_event, payload) => {
    return await backendPost('/api/project/remote-sync/preview', payload)
  })

  ipcMain.handle('api:remoteSyncApply', async (_event, payload) => {
    return await backendPost('/api/project/remote-sync/apply', payload)
  })

  ipcMain.handle('api:remoteSyncCancel', async (_event, payload) => {
    return await backendPost('/api/project/remote-sync/cancel', payload)
  })

  // ── Pentimento telemetry ─────────────────────────────────────────────────
  ipcMain.handle('api:pentimentoSessionStart', async (_e, p) => backendPost('/api/project/pentimento/session/start', p))
  ipcMain.handle('api:pentimentoFlush', async (_e, p) => backendPost('/api/project/pentimento/flush', p))
  ipcMain.handle('api:pentimentoSessionEnd', async (_e, p) => backendPost('/api/project/pentimento/session/end', p))
  ipcMain.handle('api:pentimentoAnchorHead', async (_e, p) => backendPost('/api/project/pentimento/anchor-head', p))
  ipcMain.handle('api:pentimentoReceipts', async (_e, p) => backendPost('/api/project/pentimento/receipts', p))
  ipcMain.handle('api:pentimentoHeatmap', async (_e, p) => backendPost('/api/project/pentimento/heatmap', p))
  ipcMain.handle('api:pentimentoOps', async (_e, p) => backendPost('/api/project/pentimento/ops', p))
  ipcMain.handle('api:pentimentoSummary', async (_e, p) => backendPost('/api/project/pentimento/summary', p))
  ipcMain.handle('api:pentimentoCompact', async (_e, p) => backendPost('/api/project/pentimento/compact', p))
  ipcMain.handle('api:pentimentoClear', async (_e, p) => backendPost('/api/project/pentimento/clear', p))
  ipcMain.handle('api:pentimentoStorage', async (_e, p) => backendPost('/api/project/pentimento/storage', p))
  ipcMain.handle('api:pentimentoExportFlptm', async (event, payload) => {
    try {
      const win = BrowserWindow.fromWebContents(event.sender)
      if (!win) return { status: 'error', message: 'No window' }
      const isHtml = payload?.format === 'html'
      const ext = isHtml ? 'html' : 'flptm'
      const { canceled, filePath } = await saveDialog(win, {
        title: isHtml ? 'Export Standalone Pentimento Replay' : 'Export Pentimento Replay',
        defaultPath: join(app.getPath('documents'), `${safeFileName(payload?.defaultName)}.${ext}`),
        filters: [
          isHtml
            ? { name: 'Standalone Pentimento Replay (HTML)', extensions: ['html'] }
            : { name: 'FleshNote Pentimento Replay', extensions: ['flptm'] }
        ]
      })
      if (canceled || !filePath) return { status: 'cancelled' }
      return await backendPost('/api/project/pentimento/export-flptm', {
        project_path: payload.project_path,
        dest_path: filePath,
        chapter_id: payload.chapter_id || null,
        chapter_ids: Array.isArray(payload?.chapter_ids) ? payload.chapter_ids : null,
        mode: payload.mode || 'replay',
        format: ext
      })
    } catch (err: any) {
      console.error('Export .flptm failed:', err)
      return { status: 'error', message: err.message }
    }
  })
  ipcMain.handle('api:pentimentoOpenFlptm', async (event, payload) => {
    try {
      let filePath = payload?.path
      if (filePath !== undefined && filePath !== null) {
        if (typeof filePath !== 'string' || !filePath.toLowerCase().endsWith('.flptm')) {
          return { status: 'error', message: 'Invalid .flptm path' }
        }
        if (!fs.existsSync(filePath)) return { status: 'missing' }
      } else {
        const win = BrowserWindow.fromWebContents(event.sender)
        const dialogOpts: Electron.OpenDialogOptions = {
          properties: ['openFile'],
          title: 'Open Pentimento Replay',
          filters: [{ name: 'FleshNote Pentimento Replay', extensions: ['flptm'] }]
        }
        const { canceled, filePaths } = win
          ? await openDialog(win, dialogOpts)
          : await openDialog(dialogOpts)
        if (canceled || !filePaths?.[0]) return { status: 'cancelled' }
        filePath = filePaths[0]
      }
      const stat = fs.statSync(filePath)
      if (!stat.isFile()) return { status: 'missing' }
      if (stat.size > 64 * 1024 * 1024) {
        return { status: 'error', message: '.flptm file exceeds 64 MB limit' }
      }
      const bytes = fs.readFileSync(filePath)
      return { status: 'ok', path: filePath, fileName: basename(filePath), bytes }
    } catch (err: any) {
      console.error('Open .flptm failed:', err)
      return { status: 'error', message: err.message }
    }
  })

  // Chapter history (prose rollback / Edit History)
  ipcMain.handle('api:chapterHistoryList', async (_e, p) => backendPost('/api/project/chapter/history/list', p))
  ipcMain.handle('api:chapterHistoryPreview', async (_e, p) => backendPost('/api/project/chapter/history/preview', p))
  ipcMain.handle('api:chapterHistoryPin', async (_e, p) => backendPost('/api/project/chapter/history/pin', p))
  ipcMain.handle('api:chapterHistoryRestore', async (_e, p) => backendPost('/api/project/chapter/history/restore', p))
  ipcMain.handle('api:chapterHistoryStorage', async (_e, p) => backendPost('/api/project/chapter/history/storage', p))
  ipcMain.handle('api:chapterHistoryPrune', async (_e, p) => backendPost('/api/project/chapter/history/prune', p))
  ipcMain.handle('api:chapterHistoryClear', async (_e, p) => backendPost('/api/project/chapter/history/clear', p))

  ipcMain.handle('api:getStats', async (_event, projectPath) => {
    return await backendPost('/api/project/stats', { project_path: projectPath })
  })

  ipcMain.handle('api:getAchievements', async (_event, projectPath) => {
    return await backendPost('/api/project/achievements', { project_path: projectPath })
  })

  ipcMain.handle('api:updateStat', async (_event, payload) => {
    return await backendPost('/api/project/stats/update', payload)
  })

  ipcMain.handle('api:usageTick', async (_event, payload) => {
    return await backendPost('/api/project/usage/tick', payload)
  })

  ipcMain.handle('api:usageReport', async (_event, payload) => {
    return await backendPost('/api/project/usage/report', payload)
  })

  ipcMain.handle('api:getProjectConfig', async (_event, projectPath) => {
    return await backendPost('/api/project/config', { project_path: projectPath })
  })

  ipcMain.handle('api:updateProjectConfig', async (_event, payload) => {
    return await backendPost('/api/project/config/update', payload)
  })

  ipcMain.handle('api:deleteProject', async (_event, projectPath) => {
    try {
      if (fs.existsSync(projectPath)) {
        fs.rmSync(projectPath, { recursive: true, force: true })
        return { status: 'ok' }
      }
      return { status: 'error', msg: 'Project not found on disk' }
    } catch (err: any) {
      console.error('Failed to delete project folder:', err)
      return { status: 'error', msg: err.message }
    }
  })

  // The backend lays a PDF out as a print document (page size, mirrored margins and
  // page numbers in its @page CSS); Chromium prints it here.
  async function printHtmlToPdf(html: string): Promise<Buffer> {
    const tmp = join(app.getPath('temp'), `fleshnote-print-${crypto.randomUUID()}.html`)
    const win = new BrowserWindow({
      show: false,
      webPreferences: { javascript: false, sandbox: true, contextIsolation: true }
    })
    try {
      fs.writeFileSync(tmp, html, 'utf8')
      win.webContents.on('will-navigate', (e) => e.preventDefault())
      await win.loadFile(tmp)
      return await win.webContents.printToPDF({
        preferCSSPageSize: true,
        printBackground: true,
        generateDocumentOutline: true,
        generateTaggedPDF: true
      })
    } finally {
      win.destroy()
      fs.rm(tmp, { force: true }, () => {})
    }
  }

  async function printToPdfFile(html: string, filepath: string): Promise<void> {
    fs.writeFileSync(filepath, await printHtmlToPdf(html))
  }

  // The export window's page view: the same print document as the PDF export,
  // printed in memory so the window can show the real pages.
  ipcMain.handle('api:exportPrintPreview', async (_event, payload) => {
    const res = await backendPost('/api/project/export/print-preview', payload)
    const pdf = await printHtmlToPdf(res.html)
    return { status: 'success', pdf: new Uint8Array(pdf) }
  })

  ipcMain.handle('api:exportProject', async (_event, payload) => {
    const res = await backendPost('/api/project/export', payload)
    if (res?.status !== 'print') return res
    try {
      await printToPdfFile(res.html, res.filepath)
    } catch (err: any) {
      console.error('PDF printing failed:', err)
      return { status: 'error', message: `PDF printing failed: ${err.message}` }
    }
    const { html: _html, ...rest } = res
    return { ...rest, status: 'success' }
  })

  ipcMain.handle('api:exportPreview', async (_event, payload) => {
    return await backendPost('/api/project/export/preview', payload)
  })

  ipcMain.handle('api:showItemInFolder', (_event, filepath: string) => {
    shell.showItemInFolder(filepath)
  })

  // ── Chapters ───────────────────────────────────────
  ipcMain.handle('api:getChapters', async (_event, projectPath) => {
    return await backendPost('/api/project/chapters', { project_path: projectPath })
  })

  ipcMain.handle('api:getTodos', async (_event, projectPath) => {
    return await backendPost('/api/project/todos', { project_path: projectPath })
  })

  ipcMain.handle('api:bookSearch', async (_event, payload) => {
    return await backendPost('/api/project/book/search', payload)
  })

  ipcMain.handle('api:bookReplace', async (_event, payload) => {
    return await backendPost('/api/project/book/replace', payload)
  })

  ipcMain.handle('api:bookUndo', async (_event, payload) => {
    return await backendPost('/api/project/book/undo', payload)
  })

  ipcMain.handle('api:bookUndoStatus', async (_event, payload) => {
    return await backendPost('/api/project/book/undo/status', payload)
  })

  ipcMain.handle('api:createChapter', async (_event, payload) => {
    return await backendPost('/api/project/chapter/create', payload)
  })

  ipcMain.handle('api:bulkCreateChapters', async (_event, payload) => {
    return await backendPost('/api/project/chapters/bulk-create', payload)
  })

  ipcMain.handle('api:loadChapterContent', async (_event, payload) => {
    return await backendPost('/api/project/chapter/load', payload)
  })

  ipcMain.handle('api:saveChapterContent', async (_event, payload) => {
    return await backendPost('/api/project/chapter/save', payload)
  })

  ipcMain.handle('api:updateChapter', async (_event, payload) => {
    return await backendPost('/api/project/chapter/update', payload)
  })

  ipcMain.handle('api:deleteChapter', async (_event, payload) => {
    return await backendPost('/api/project/chapter/delete', payload)
  })

  ipcMain.handle('api:insertChapter', async (_event, payload) => {
    return await backendPost('/api/project/chapter/insert', payload)
  })

  // ── Characters ─────────────────────────────────────
  ipcMain.handle('api:getCharacters', async (_event, projectPath) => {
    return await backendPost('/api/project/characters', { project_path: projectPath })
  })

  ipcMain.handle('api:createCharacter', async (_event, payload) => {
    return await backendPost('/api/project/character/create', payload)
  })

  ipcMain.handle('api:bulkCreateCharacters', async (_event, payload) => {
    return await backendPost('/api/project/characters/bulk-create', payload)
  })

  ipcMain.handle('api:updateCharacter', async (_event, payload) => {
    return await backendPost('/api/project/character/update', payload)
  })

  ipcMain.handle('api:deleteCharacter', async (_event, payload) => {
    return await backendPost('/api/project/character/delete', payload)
  })

  // ── Locations ──────────────────────────────────────
  ipcMain.handle('api:getLocations', async (_event, projectPath) => {
    return await backendPost('/api/project/locations', { project_path: projectPath })
  })

  ipcMain.handle('api:createLocation', async (_event, payload) => {
    return await backendPost('/api/project/location/create', payload)
  })

  ipcMain.handle('api:updateLocation', async (_event, payload) => {
    return await backendPost('/api/project/location/update', payload)
  })

  ipcMain.handle('api:deleteLocation', async (_event, payload) => {
    return await backendPost('/api/project/location/delete', payload)
  })

  ipcMain.handle('api:getWeatherStates', async (_event, payload) => {
    return await backendPost('/api/project/location/weather', payload)
  })

  ipcMain.handle('api:createWeatherState', async (_event, payload) => {
    return await backendPost('/api/project/location/weather/create', payload)
  })

  ipcMain.handle('api:updateWeatherState', async (_event, payload) => {
    return await backendPost('/api/project/location/weather/update', payload)
  })

  ipcMain.handle('api:deleteWeatherState', async (_event, payload) => {
    return await backendPost('/api/project/location/weather/delete', payload)
  })

  // ── Groups ─────────────────────────────────────────
  ipcMain.handle('api:getGroups', async (_event, projectPath) => {
    return await backendPost('/api/project/groups', { project_path: projectPath })
  })

  ipcMain.handle('api:createGroup', async (_event, payload) => {
    return await backendPost('/api/project/group/create', payload)
  })

  ipcMain.handle('api:updateGroup', async (_event, payload) => {
    return await backendPost('/api/project/group/update', payload)
  })

  ipcMain.handle('api:deleteGroup', async (_event, payload) => {
    return await backendPost('/api/project/group/delete', payload)
  })

  ipcMain.handle('api:getGroupMembers', async (_event, payload) => {
    return await backendPost('/api/project/group/members', payload)
  })

  ipcMain.handle('api:addGroupMember', async (_event, payload) => {
    return await backendPost('/api/project/group/member/add', payload)
  })

  ipcMain.handle('api:updateGroupMember', async (_event, payload) => {
    return await backendPost('/api/project/group/member/update', payload)
  })

  ipcMain.handle('api:removeGroupMember', async (_event, payload) => {
    return await backendPost('/api/project/group/member/remove', payload)
  })

  ipcMain.handle('api:getCharacterMemberships', async (_event, payload) => {
    return await backendPost('/api/project/character/memberships', payload)
  })

  // ── Entities ───────────────────────────────────────
  ipcMain.handle('api:getEntities', async (_event, projectPath) => {
    return await backendPost('/api/project/entities', { project_path: projectPath })
  })

  ipcMain.handle('api:createLoreEntity', async (_event, payload) => {
    return await backendPost('/api/project/lore-entity/create', payload)
  })

  ipcMain.handle('api:updateLoreEntity', async (_event, payload) => {
    return await backendPost('/api/project/lore-entity/update', payload)
  })

  ipcMain.handle('api:deleteLoreEntity', async (_event, payload) => {
    return await backendPost('/api/project/lore-entity/delete', payload)
  })

  ipcMain.handle('api:appendEntityDescription', async (_event, payload) => {
    return await backendPost('/api/project/entity/append-description', payload)
  })

  ipcMain.handle('api:addEntityAlias', async (_event, payload) => {
    return await backendPost('/api/project/entity/add-alias', payload)
  })

  ipcMain.handle('api:searchEntities', async (_event, payload) => {
    return await backendPost('/api/project/entities/search', payload)
  })

  ipcMain.handle('api:scanEntityReferences', async (_event, payload) => {
    return await backendPost('/api/project/entity/scan-references', payload)
  })

  ipcMain.handle('api:replaceEntityReferences', async (_event, payload) => {
    return await backendPost('/api/project/entity/replace-references', payload)
  })

  // ── Name Generator ─────────────────────────────────
  ipcMain.handle('api:generateName', async (_event, payload) => {
    return await backendPost('/api/name-gen/generate', payload)
  })

  ipcMain.handle('api:generateLocationName', async (_event, payload) => {
    return await backendPost('/api/name-gen/generate-location', payload)
  })

  ipcMain.handle('api:getNameGenPresets', async (_event, payload) => {
    return await backendPost('/api/name-gen/presets', payload)
  })
  
  ipcMain.handle('api:getNameGenOrigins', async (_event, payload) => {
    return await backendPost('/api/name-gen/origins', payload)
  })


  // ── Entity Manager ────────────────────────────────────
  ipcMain.handle('api:bulkDeleteEntities', async (_event, payload) => {
    return await backendPost('/api/project/entities/bulk-delete', payload)
  })

  ipcMain.handle('api:mergeEntities', async (_event, payload) => {
    return await backendPost('/api/project/entities/merge', payload)
  })

  // ── Quick Notes ────────────────────────────────────
  ipcMain.handle('api:getQuickNotes', async (_event, projectPath) => {
    return await backendPost('/api/project/quick-notes', { project_path: projectPath })
  })

  ipcMain.handle('api:createQuickNote', async (_event, payload) => {
    return await backendPost('/api/project/quick-note/create', payload)
  })

  ipcMain.handle('api:updateQuickNote', async (_event, payload) => {
    return await backendPost('/api/project/quick-note/update', payload)
  })

  ipcMain.handle('api:deleteQuickNote', async (_event, payload) => {
    return await backendPost('/api/project/quick-note/delete', payload)
  })

  // ── Annotations ────────────────────────────────────
  ipcMain.handle('api:getAnnotations', async (_event, projectPath) => {
    return await backendPost('/api/project/annotations', { project_path: projectPath })
  })

  ipcMain.handle('api:createAnnotation', async (_event, payload) => {
    return await backendPost('/api/project/annotation/create', payload)
  })

  ipcMain.handle('api:updateAnnotation', async (_event, payload) => {
    return await backendPost('/api/project/annotation/update', payload)
  })

  ipcMain.handle('api:deleteAnnotation', async (_event, payload) => {
    return await backendPost('/api/project/annotation/delete', payload)
  })

  // ── Knowledge States ─────────────────────────────────
  ipcMain.handle('api:createKnowledge', async (_event, payload) => {
    return await backendPost('/api/project/knowledge/create', payload)
  })

  ipcMain.handle('api:updateKnowledge', async (_event, payload) => {
    return await backendPost('/api/project/knowledge/update', payload)
  })

  ipcMain.handle('api:deleteKnowledge', async (_event, payload) => {
    return await backendPost('/api/project/knowledge/delete', payload)
  })

  ipcMain.handle('api:getKnowledgeForEntity', async (_event, payload) => {
    return await backendPost('/api/project/knowledge/for-entity', payload)
  })

  ipcMain.handle('api:getKnowledgeForCharacter', async (_event, payload) => {
    return await backendPost('/api/project/knowledge/for-character', payload)
  })

  // ── Relationships ────────────────────────────────────
  ipcMain.handle('api:createRelationship', async (_event, payload) => {
    return await backendPost('/api/project/relationship/create', payload)
  })

  ipcMain.handle('api:updateRelationship', async (_event, payload) => {
    return await backendPost('/api/project/relationship/update', payload)
  })

  ipcMain.handle('api:deleteRelationship', async (_event, payload) => {
    return await backendPost('/api/project/relationship/delete', payload)
  })

  ipcMain.handle('api:getRelationshipsForCharacter', async (_event, payload) => {
    return await backendPost('/api/project/relationships/for-character', payload)
  })

  // ── Secrets ─────────────────────────────────────────
  ipcMain.handle('api:getSecrets', async (_event, projectPath) => {
    return await backendPost('/api/project/secrets', { project_path: projectPath })
  })

  ipcMain.handle('api:createSecret', async (_event, payload) => {
    return await backendPost('/api/project/secret/create', payload)
  })

  ipcMain.handle('api:updateSecret', async (_event, payload) => {
    return await backendPost('/api/project/secret/update', payload)
  })

  // ── Twists ──────────────────────────────────────────
  ipcMain.handle('api:getTwists', async (_event, projectPath) => {
    return await backendPost('/api/project/twists', { project_path: projectPath })
  })

  ipcMain.handle('api:getTwistsForPlanner', async (_event, projectPath) => {
    return await backendPost('/api/project/twists/planner', { project_path: projectPath })
  })

  ipcMain.handle('api:createTwist', async (_event, payload) => {
    return await backendPost('/api/project/twist/create', payload)
  })

  ipcMain.handle('api:updateTwist', async (_event, payload) => {
    return await backendPost('/api/project/twist/update', payload)
  })

  ipcMain.handle('api:getTwistDetail', async (_event, payload) => {
    return await backendPost('/api/project/twist/detail', payload)
  })

  ipcMain.handle('api:deleteTwist', async (_event, payload) => {
    return await backendPost('/api/project/twist/delete', payload)
  })

  // ── Calendar ───────────────────────────────────────
  ipcMain.handle('api:getCalendarConfig', async (_event, projectPath) => {
    return await backendPost('/api/project/calendar/config', { project_path: projectPath })
  })

  ipcMain.handle('api:updateCalendarConfig', async (_event, payload) => {
    return await backendPost('/api/project/calendar/update', payload)
  })

  ipcMain.handle('api:renameCalendarMonths', async (_event, payload) => {
    return await backendPost('/api/project/calendar/rename-months', payload)
  })

  ipcMain.handle('api:calculateAge', async (_event, payload) => {
    return await backendPost('/api/project/calendar/calculate-age', payload)
  })

  // ── History Timeline ─────────────────────────────────
  ipcMain.handle('api:getHistoryEntries', async (_event, payload) => {
    return await backendPost('/api/project/history/list', payload)
  })

  ipcMain.handle('api:createHistoryEntry', async (_event, payload) => {
    return await backendPost('/api/project/history/create', payload)
  })

  ipcMain.handle('api:updateHistoryEntry', async (_event, payload) => {
    return await backendPost('/api/project/history/update', payload)
  })

  ipcMain.handle('api:deleteHistoryEntry', async (_event, payload) => {
    return await backendPost('/api/project/history/delete', payload)
  })

  // ── World Times ────────────────────────────────────
  ipcMain.handle('api:getWorldTimes', async (_e, p) => backendPost('/api/project/world-times/list', p))
  ipcMain.handle('api:createWorldTime', async (_e, p) => backendPost('/api/project/world-times/create', p))
  ipcMain.handle('api:updateWorldTime', async (_e, p) => backendPost('/api/project/world-times/update', p))
  ipcMain.handle('api:deleteWorldTime', async (_e, p) => backendPost('/api/project/world-times/delete', p))

  // ── Sketchboards ───────────────────────────────────
  ipcMain.handle('api:listBoards', async (_e, p) => backendPost('/api/project/boards/list', p))
  ipcMain.handle('api:createBoard', async (_e, p) => backendPost('/api/project/boards/create', p))
  ipcMain.handle('api:updateBoard', async (_e, p) => backendPost('/api/project/boards/update', p))
  ipcMain.handle('api:deleteBoard', async (_e, p) => backendPost('/api/project/boards/delete', p))
  ipcMain.handle('api:loadBoard', async (_e, p) => backendPost('/api/project/boards/load', p))
  ipcMain.handle('api:boardBatch', async (_e, p) => backendPost('/api/project/boards/batch', p))
  ipcMain.handle('api:generatedBoard', async (_e, p) =>
    backendPost('/api/project/boards/generated', p)
  )
  ipcMain.handle('api:boardsForEntity', async (_e, p) =>
    backendPost('/api/project/boards/for-entity', p)
  )

  // ── Image References ──────────────────────────────
  ipcMain.handle('dialog:openImage', async () => {
    const { canceled, filePaths } = await openDialog({
      properties: ['openFile'],
      title: 'Select Image',
      filters: [
        { name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp'] },
        { name: 'All Files', extensions: ['*'] }
      ]
    })
    if (canceled) return null
    return filePaths[0]
  })
  ipcMain.handle('dialog:openFont', async () => {
    const { canceled, filePaths } = await openDialog({
      properties: ['openFile'],
      title: 'Select Font',
      filters: [
        { name: 'Fonts', extensions: ['ttf', 'otf', 'woff2', 'woff'] },
        { name: 'All Files', extensions: ['*'] }
      ]
    })
    if (canceled) return null
    return filePaths[0]
  })
  ipcMain.handle('api:uploadImageRef', async (_e, p) => backendPost('/api/project/image-ref/upload', p))

  // ── Book cover ────────────────────────────────────
  ipcMain.handle('api:coverGet', async (_e, p) => backendPost('/api/project/cover/get', p))
  ipcMain.handle('api:coverAddImage', async (_e, p) => backendPost('/api/project/cover/add-image', p))
  ipcMain.handle('api:coverAddFont', async (_e, p) => backendPost('/api/project/cover/add-font', p))
  ipcMain.handle('api:coverSave', async (_e, p) => backendPost('/api/project/cover/save', p))
  ipcMain.handle('api:coverCleanup', async (_e, p) => backendPost('/api/project/cover/cleanup', p))
  ipcMain.handle('api:coverExportWrap', async (_e, p) => {
    const res = await backendPost('/api/project/cover/export-wrap', p)
    if (res?.status !== 'print') return res
    try {
      await printToPdfFile(res.html, res.filepath)
    } catch (err: any) {
      return { status: 'error', message: `Cover PDF printing failed: ${err.message}` }
    }
    const { html: _html, ...rest } = res
    return { ...rest, status: 'success' }
  })
  ipcMain.handle('api:coverFontPackStatus', async (_e, p) => backendPost('/api/cover/font-pack/status', p || {}))
  ipcMain.handle('api:coverFontPackDownload', async (_e, p) => backendPost('/api/cover/font-pack/download', p || {}))
  ipcMain.handle('api:coverFontPackRemove', async (_e, p) => backendPost('/api/cover/font-pack/remove', p || {}))
  ipcMain.handle('api:coverReadFont', async (_e, p) => backendPost('/api/cover/read-font', p))
  // The cover editor draws images on a canvas it saves as PNG; images loaded from
  // fleshnote-asset:// would taint that canvas, so it gets the bytes instead.
  // Only the project's own cover assets can be read.
  ipcMain.handle('api:coverReadImage', async (_e, { project_path, path: rel }) => {
    const m = /^assets\/cover\/(?:img|front|spine|back)_[0-9a-f]{12}\.(png|jpe?g|webp|gif|bmp)$/.exec(rel || '')
    if (!m || typeof project_path !== 'string') return null
    const full = join(project_path, ...rel.split('/'))
    if (!fs.existsSync(full) || fs.lstatSync(full).isSymbolicLink()) return null
    const ext = m[1] === 'jpg' ? 'jpeg' : m[1]
    return { mime: `image/${ext}`, data: new Uint8Array(fs.readFileSync(full)) }
  })
  // The icon cropper also draws images on a canvas and saves the result as PNG.
  // fleshnote-asset:// images would taint that canvas, so give it the bytes too.
  ipcMain.handle('api:readAssetImage', async (_e, { project_path, path: rel }) => {
    if (typeof project_path !== 'string' || typeof rel !== 'string') return null
    const normalized = rel.replace(/\\/g, '/')
    if (!normalized || normalized.includes('\0')) return null
    const parts = normalized.split('/')
    if (parts[0] !== 'assets' || parts.length < 2 || parts.some(p => !p || p === '.' || p === '..')) return null
    const m = /\.(png|jpe?g|webp|gif|bmp)$/i.exec(normalized)
    if (!m) return null
    const full = join(project_path, ...parts)
    if (!fs.existsSync(full) || fs.lstatSync(full).isSymbolicLink()) return null
    const ext = m[1].toLowerCase() === 'jpg' ? 'jpeg' : m[1].toLowerCase()
    return { mime: `image/${ext}`, data: new Uint8Array(fs.readFileSync(full)) }
  })
  ipcMain.handle('api:createImageRef', async (_e, p) => backendPost('/api/project/image-ref/create', p))
  ipcMain.handle('api:saveIconCrop', async (_e, p) => backendPost('/api/project/image-ref/save-icon', p))
  ipcMain.handle('api:updateImageRef', async (_e, p) => backendPost('/api/project/image-ref/update', p))
  ipcMain.handle('api:deleteImageRef', async (_e, p) => backendPost('/api/project/image-ref/delete', p))
  ipcMain.handle('api:getImageRefsForEntity', async (_e, p) => backendPost('/api/project/image-refs/for-entity', p))
  ipcMain.handle('api:getBulkEntityIcons', async (_e, p) => backendPost('/api/project/image-refs/bulk-icons', p))
  ipcMain.handle('api:deleteAssetFile', async (_event, { project_path, image_path }) => {
    try {
      const fullPath = join(project_path, image_path)
      // Safety: Ensure we're within the assets directory to prevent arbitrary file deletion
      if (!fullPath.replace(/\\/g, '/').includes('/assets/')) {
        return { status: 'error', msg: 'Invalid path' }
      }
      if (fs.existsSync(fullPath)) {
        fs.unlinkSync(fullPath)
        return { status: 'ok' }
      }
      return { status: 'error', msg: 'File not found' }
    } catch (err: any) {
      console.error('Failed to delete asset file:', err)
      return { status: 'error', msg: err.message }
    }
  })

  // ── Planner ────────────────────────────────────────
  ipcMain.handle('api:loadPlanner', async (_event, projectPath) => {
    return await backendPost('/api/project/planner/load', { project_path: projectPath })
  })

  ipcMain.handle('api:updatePlannerSettings', async (_event, payload) => {
    return await backendPost('/api/project/planner/settings', payload)
  })

  ipcMain.handle('api:savePlannerBlock', async (_event, payload) => {
    return await backendPost('/api/project/planner/save-block', payload)
  })

  ipcMain.handle('api:savePlannerArc', async (_event, payload) => {
    return await backendPost('/api/project/planner/save-arc', payload)
  })

  ipcMain.handle('api:deletePlannerBlock', async (_event, payload) => {
    return await backendPost('/api/project/planner/delete-block', payload)
  })

  ipcMain.handle('api:deletePlannerArc', async (_event, payload) => {
    return await backendPost('/api/project/planner/delete-arc', payload)
  })

  ipcMain.handle('api:getPlannerFrameworks', async () => {
    return await backendGet('/api/project/planner/frameworks')
  })

  ipcMain.handle('api:getFrameworkRecommendations', async (_event, payload) => {
    return await backendPost('/api/project/planner/recommendations', payload)
  })

  ipcMain.handle('api:synthesizeArchitecture', async (_event, payload) => {
    return await backendPost('/api/project/planner/synthesize', payload)
  })

  ipcMain.handle('api:applyPlannerFramework', async (_event, payload) => {
    return await backendPost('/api/project/planner/apply-framework', payload)
  })

  // ── Import ─────────────────────────────────────────
  ipcMain.handle('api:importSplitPreview', async (_event, payload) => {
    return await backendPost('/api/project/import/split-preview', payload)
  })

  ipcMain.handle('api:importConfirmSplits', async (_event, payload) => {
    return await backendPost('/api/project/import/confirm-splits', payload)
  })

  ipcMain.handle('api:importNerExtract', async (_event, payload) => {
    // payload can be { text } or { text, language }
    return await backendPost('/api/project/import/ner-extract', payload)
  })

  ipcMain.handle('api:importNerAnalyze', async (_event, payload) => {
    return await backendPost('/api/project/import/ner-analyze', payload)
  })

  ipcMain.handle('api:importNerProgress', async (_event, jobId: string) => {
    return await backendPost('/api/project/import/ner-progress', { job_id: jobId })
  })

  ipcMain.handle('api:importBulkCreateEntities', async (_event, payload) => {
    return await backendPost('/api/project/import/bulk-create-entities', payload)
  })

  ipcMain.handle('api:importExternalEntities', async (_event, payload) => {
    return await backendPost('/api/project/import/external-entities', payload)
  })

  ipcMain.handle('api:importExternalEntitiesConfirm', async (_event, payload) => {
    return await backendPost('/api/project/import/external-entities-confirm', payload)
  })

  // ── NLP Configuration ──────────────────────────────
  ipcMain.handle('api:checkNlpModel', async (_event, langCode) => {
    return await backendPost('/api/settings/check-model', { lang_code: langCode })
  })

  ipcMain.handle('api:loadNlpModel', async (_event, language) => {
    return await backendPost('/api/nlp/load', { language })
  })

  // ── Synonyms ────────────────────────────────────────
  ipcMain.handle('api:synonymLookup', async (_event, payload) => {
    return await backendPost('/api/synonyms/lookup', payload)
  })

  ipcMain.handle('api:checkWordnetData', async () => {
    return await backendPost('/api/synonyms/check-data', {})
  })

  ipcMain.handle('api:ensureWordnetData', async () => {
    return await backendPost('/api/synonyms/ensure-data', {})
  })

  // ── Spell Check ────────────────────────────────────
  ipcMain.handle('api:spellCheck', async (_event, payload) => {
    return await backendPost('/api/project/spellcheck', payload)
  })

  ipcMain.handle('api:spellCheckIgnore', async (event, payload) => {
    const result = await backendPost('/api/project/spellcheck/ignore', payload)
    if (payload?.word) addWordToSpellcheckDictionary(event.sender.session, payload.word)
    return result
  })

  // ── Janitor ────────────────────────────────────────
  ipcMain.handle('api:janitorAnalyze', async (_event, payload) => {
    return await backendPost('/api/project/janitor/analyze', payload)
  })
  ipcMain.handle('api:janitorLinkAll', async (_event, payload) => {
    return await backendPost('/api/project/janitor/link-all', payload)
  })
  ipcMain.handle('api:janitorSensesOverview', async (_event, payload) => {
    return await backendPost('/api/project/janitor/senses-overview', payload)
  })
  ipcMain.handle('api:storyPulse', async (_event, payload) => {
    return await backendPost('/api/project/story-pulse', payload)
  })
  ipcMain.handle('api:storyPulseCorrect', async (_event, payload) => {
    return await backendPost('/api/project/story-pulse/correct', payload)
  })

  // ── Auto Updater ───────────────────────────────────
  ipcMain.handle('api:checkForUpdates', () => {
    if (!app.isPackaged) return // don't check in dev mode

    const isAppImage = process.env.APPIMAGE !== undefined
    const canAutoUpdate = process.platform === 'win32' || isAppImage

    autoUpdater.autoDownload = false
    autoUpdater.autoInstallOnAppQuit = false

    if (!autoUpdater.listenerCount('update-available')) {
      autoUpdater.on('update-available', (info) => {
        BrowserWindow.getAllWindows().forEach((win) => {
          win.webContents.send('update-event', {
            type: 'update-available',
            info,
            canAutoUpdate,
            manualDownloadUrl: manualDownloadUrl(info.version)
          })
        })
      })
      autoUpdater.on('update-not-available', (info) => {
        BrowserWindow.getAllWindows().forEach((win) => {
          win.webContents.send('update-event', { type: 'update-not-available', info })
        })
      })
      autoUpdater.on('error', (err) => {
        console.error('Updater error:', err)
        BrowserWindow.getAllWindows().forEach((win) => {
          win.webContents.send('update-event', { type: 'error', message: err.message })
        })
      })
      autoUpdater.on('download-progress', (progressObj) => {
        BrowserWindow.getAllWindows().forEach((win) => {
          win.webContents.send('update-event', { type: 'download-progress', progress: progressObj.percent })
        })
      })
      autoUpdater.on('update-downloaded', (info) => {
        BrowserWindow.getAllWindows().forEach((win) => {
          win.webContents.send('update-event', { type: 'update-downloaded', info })
        })
      })
    }

    return queueUpdateCheck()
  })

  ipcMain.handle('api:downloadUpdate', () => {
    autoUpdater.downloadUpdate().catch((err) => console.error('Failed to download update:', err))
  })

  ipcMain.handle('api:installUpdate', () => {
    autoUpdater.quitAndInstall()
  })

  // ── Dev Tools ──────────────────────────────────────
  app.on('browser-window-created', (_, window) => {
    optimizer.watchWindowShortcuts(window)
  })

  ipcMain.on('ping', () => console.log('pong'))

  createWindow()

  app.on('activate', function () {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    if (pythonProcess) {
      pythonProcess.kill('SIGKILL')
      pythonProcess = null
    }
    app.quit()
  }
})

app.on('will-quit', () => {
  platformAuth?.cancelLogin()
  if (pythonProcess) {
    pythonProcess.kill('SIGKILL')
    pythonProcess = null
  }
})
