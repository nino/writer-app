import { app, BrowserWindow, Menu, dialog, ipcMain, shell, nativeTheme, type IpcMainInvokeEvent, type MenuItemConstructorOptions } from 'electron'
import fs from 'fs/promises'
import path from 'path'
import { fileURLToPath, pathToFileURL } from 'url'
import type { Calls, Command } from './bridge'
import { checkB2, upload } from './b2'
import { look, onScreen, readSession, writeSession, type Remembered } from './session'
import { forgetKeys, missing, readKeys, status, storeKeys } from './keys'

const DEV = process.env.FOOLSCAP_DEV // address of a running `vite` server
const isMac = process.platform === 'darwin'
const FILTERS = [{ name: 'Markdown', extensions: ['md', 'markdown', 'txt'] }]

/** Per window: the file it holds, the files it may touch, and whether it may close. */
interface State extends Remembered { allowed: Set<string>; mayClose: boolean; first: boolean }
const windows = new Map<BrowserWindow, State>()
/** The windows to bring back at the next start, the front one last. Those that close because the app quits stay in it. */
let session: State[] = []
let sessionTimer: NodeJS.Timeout | undefined
function remember(now = false) {
  clearTimeout(sessionTimer)
  if (now) writeSession(session)
  else sessionTimer = setTimeout(() => writeSession(session), 500)
}
let quitting = false
let nextId = 1

const real = (p: string) => fs.realpath(p).catch(() => path.resolve(p))

async function openWindow({ file = null, draft, bounds, shape, place }: Partial<Remembered> = {}) {
  if (file) {
    file = path.resolve(file)
    const target = await real(file)
    for (const [win, s] of windows) {
      if (s.file && (await real(s.file)) === target) { win.show(); return win }
    }
    app.addRecentDocument(file)
  }
  const first = windows.size === 0
  const near = BrowserWindow.getFocusedWindow()?.getBounds()
  const win = new BrowserWindow({
    width: 980, height: 1040, minWidth: 420, minHeight: 320,
    ...(bounds ? onScreen(bounds) : near && { x: near.x + 24, y: near.y + 24 }),
    title: file ? path.basename(file) : 'Untitled',
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#191b1a' : '#cfd2cc',
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, sandbox: true },
  })
  const state: State = {
    file, allowed: new Set(file ? [file] : []), mayClose: false,
    // The first untitled window continues the last draft; later ones start their own.
    draft: draft ?? (first && !file ? 'main' : `${Date.now()}-${nextId++}`), first, place,
  }
  windows.set(win, state)
  session.push(state)
  if (shape === 'maximized') win.maximize()
  else if (shape === 'fullscreen') win.setFullScreen(true)
  else if (shape === 'minimized') win.minimize()
  Object.assign(state, look(win), shape && { bounds, shape })
  remember(true)
  // While the app quits, windows that go away move the others to the front.
  const looked = () => { if (!quitting && !win.isDestroyed()) { Object.assign(state, look(win)); remember() } }
  for (const e of ['resize', 'move', 'maximize', 'unmaximize', 'minimize', 'restore', 'enter-full-screen', 'leave-full-screen']) win.on(e as 'resize', looked)
  win.on('focus', () => { if (!quitting) { session = [...session.filter(s => s !== state), state]; remember() } })
  if (file) win.setRepresentedFilename(file)
  win.on('closed', () => {
    windows.delete(win)
    // Except on macOS, closing the last window quits the app.
    if (!quitting && (isMac || windows.size)) session = session.filter(s => s !== state)
    remember(true)
  })
  win.on('close', e => {
    if (state.mayClose || win.webContents.isCrashed()) return
    e.preventDefault()
    win.webContents.send('command', quitting ? 'quit' : 'close')
  })
  win.webContents.on('will-navigate', e => e.preventDefault())
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^(https?|mailto):/i.test(url)) shell.openExternal(url)
    return { action: 'deny' }
  })
  if (DEV) win.loadURL(DEV)
  else win.loadFile(path.join(__dirname, '../dist/index.html'))
  return win
}

type Event = IpcMainInvokeEvent
const winOf = (e: Event) => BrowserWindow.fromWebContents(e.sender)!
const stateOf = (e: Event) => windows.get(winOf(e))!
function check(e: Event, file: string) {
  if (!stateOf(e).allowed.has(file)) throw new Error('This window has no access to that file.')
}
function setFile(win: BrowserWindow, file: string) {
  const s = windows.get(win)!
  s.file = file
  s.allowed.add(file)
  remember()
  win.setRepresentedFilename(file)
  app.addRecentDocument(file)
}

/** One handler for every call in the bridge; a missing or mistyped one does not compile. */
const handlers: { [K in keyof Calls]: (e: Event, ...args: Parameters<Calls[K]>) => ReturnType<Calls[K]> } = {
  start: async e => { const s = stateOf(e); return { file: s.file, draft: s.draft, first: s.first, place: s.place } },
  read: async (e, file) => {
    check(e, file)
    const text = await fs.readFile(file, 'utf8')
    return { text, mtime: (await fs.stat(file)).mtimeMs, base: pathToFileURL(file).href }
  },
  mtime: async (e, file) => { check(e, file); return (await fs.stat(file)).mtimeMs },
  write: async (e, file, text) => {
    check(e, file)
    await fs.writeFile(file, String(text))
    return (await fs.stat(file)).mtimeMs
  },
  saveAs: async (e, name) => {
    const win = winOf(e), s = stateOf(e)
    const folder = s.file ? path.dirname(s.file) : app.getPath('documents')
    const r = await dialog.showSaveDialog(win, { defaultPath: path.join(folder, path.basename(String(name))), filters: FILTERS })
    if (r.canceled) return null
    setFile(win, r.filePath)
    return { path: r.filePath, base: pathToFileURL(r.filePath).href }
  },
  open: async e => {
    const r = await dialog.showOpenDialog(winOf(e), { filters: FILTERS, properties: ['openFile', 'multiSelections'] })
    for (const f of r.filePaths) await openWindow({ file: f })
  },
  newWindow: async (_e, draft) => {
    if (!draft) { await openWindow(); return }
    await restored
    if (!session.some(s => s.draft === draft)) await openWindow({ draft: String(draft) })
  },
  place: async (e, place) => { stateOf(e).place = place; remember() },
  title: async (e, name, edited) => {
    const win = winOf(e)
    win.setTitle(edited && !isMac ? `${name} (edited)` : name)
    win.setDocumentEdited(!!edited)
  },
  confirmClose: async (e, name) => {
    const r = await dialog.showMessageBox(winOf(e), {
      type: 'warning', message: `Do you want to save “${name}”?`, detail: 'It isn’t in a file yet. If you don’t save it, the text is lost.',
      buttons: ['Save…', 'Cancel', 'Don’t save'], defaultId: 0, cancelId: 1,
    })
    return (['save', 'cancel', 'discard'] as const)[r.response]
  },
  close: async e => {
    e.sender.session.flushStorageData()
    stateOf(e).mayClose = true
    winOf(e).close()
    if (quitting) setImmediate(() => app.quit())
  },
  stay: async () => {
    quitting = false
    // Windows that had already closed are not coming back.
    const open = new Set(windows.values())
    session = session.filter(s => open.has(s))
    remember()
  },
  pdf: async (e, name) => {
    const win = winOf(e), s = stateOf(e)
    const folder = s.file ? path.dirname(s.file) : app.getPath('documents')
    const r = await dialog.showSaveDialog(win, {
      defaultPath: path.join(folder, path.basename(String(name)).replace(/\.\w+$/, '') + '.pdf'),
      filters: [{ name: 'PDF', extensions: ['pdf'] }],
    })
    if (r.canceled) return null
    await fs.writeFile(r.filePath, await win.webContents.printToPDF({ preferCSSPageSize: true, printBackground: true }))
    return r.filePath
  },
  keys: async () => status(await readKeys()),
  storeKeys: async (_e, text) => {
    const keys = await storeKeys(String(text))
    if (!missing(keys).length) await checkB2(keys)
    return status(keys)
  },
  forgetKeys: async () => { await forgetKeys(); return status({}) },
  encoder: () => fs.readFile(path.join(__dirname, 'encoder.js'), 'utf8'),
  upload: async (_e, key, bytes) => upload(await readKeys(), String(key), bytes),
  // The library for this is large, so it is loaded on first use.
  altText: async (_e, key) => (await import('./alttext')).writeAltText(await readKeys(), String(key)),
}
for (const [name, f] of Object.entries(handlers)) ipcMain.handle(name, f as (e: Event, ...args: unknown[]) => unknown)
ipcMain.handle('openDropped', async (_e, file: string) => { if (/\.(md|markdown|txt)$/i.test(file)) await openWindow({ file }) })

function buildMenu() {
  const item = (label: string, accelerator: string, command: Command): MenuItemConstructorOptions => ({
    label, accelerator,
    click: (_i, win) => (win as BrowserWindow | undefined)?.webContents.send('command', command),
  })
  const openAny = async () => {
    const r = await dialog.showOpenDialog({ filters: FILTERS, properties: ['openFile', 'multiSelections'] })
    for (const f of r.filePaths) openWindow({ file: f })
  }
  const menu: MenuItemConstructorOptions[] = [
    ...(isMac ? [{ role: 'appMenu' as const }] : []),
    {
      label: 'File',
      submenu: [
        { label: 'New', accelerator: 'CmdOrCtrl+N', click: () => openWindow() },
        { label: 'Open…', accelerator: 'CmdOrCtrl+O', click: openAny },
        ...(isMac ? [{ role: 'recentDocuments' as const, submenu: [{ role: 'clearRecentDocuments' as const }] }] : []),
        { type: 'separator' },
        item('Save', 'CmdOrCtrl+S', 'save'),
        item('Save As…', 'CmdOrCtrl+Shift+S', 'saveAs'),
        { type: 'separator' },
        item('Settings…', 'CmdOrCtrl+,', 'setup'),
        item('Export as PDF…', 'CmdOrCtrl+Shift+E', 'pdf'),
        item('Print…', 'CmdOrCtrl+P', 'print'),
        { type: 'separator' },
        isMac ? { role: 'close' } : { role: 'quit' },
      ],
    },
    {
      label: 'Edit',
      submenu: [
        item('Undo', 'CmdOrCtrl+Z', 'undo'),
        item('Redo', isMac ? 'Cmd+Shift+Z' : 'Ctrl+Y', 'redo'),
        { type: 'separator' },
        { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' },
        { type: 'separator' },
        item('Find…', 'CmdOrCtrl+F', 'find'),
      ],
    },
    { label: 'View', submenu: [{ role: 'togglefullscreen' }, ...(app.isPackaged ? [] : [{ role: 'reload' as const }, { role: 'toggleDevTools' as const }])] },
    { role: 'windowMenu' },
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(menu))
}

// ---- opening files from the system

const fromArgs = (argv: string[], cwd: string) => argv.slice(app.isPackaged ? 1 : 2)
  // Linux desktops pass addresses instead of paths.
  .map(a => a.startsWith('file://') ? fileURLToPath(a) : a)
  .filter(a => /\.(md|markdown|txt)$/i.test(a)).map(a => path.resolve(cwd, a))
const waiting: string[] = []
let ready = false
let done = () => {}
/** Settled once the windows of the last session are open again. */
const restored = new Promise<void>(r => { done = r })

app.on('open-file', (e, file) => { // macOS: Finder, the Dock and Open Recent
  e.preventDefault()
  if (ready) openWindow({ file })
  else waiting.push(file)
})

if (process.env.FOOLSCAP_PROFILE) app.setPath('userData', process.env.FOOLSCAP_PROFILE)
if (!app.requestSingleInstanceLock()) app.quit()
else {
  app.on('second-instance', (_e, argv, cwd) => {
    const list = fromArgs(argv, cwd)
    if (list.length) list.forEach(file => openWindow({ file }))
    else openWindow()
  })
  app.whenReady().then(async () => {
    buildMenu()
    // The packaged app has its own icon; in development it would be Electron's.
    if (!app.isPackaged) app.dock?.setIcon(path.join(__dirname, '../build/icon.png'))
    ready = true
    const list = [...waiting, ...fromArgs(process.argv, process.cwd())]
    for (const w of readSession()) await openWindow(w)
    done()
    for (const file of list) await openWindow({ file })
    if (!windows.size) await openWindow()
  })
}
app.on('activate', () => { if (ready && !windows.size) openWindow() })
app.on('before-quit', () => { quitting = true })
app.on('window-all-closed', () => { if (!isMac || quitting) app.quit() })
