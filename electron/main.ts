import { app, BrowserWindow, Menu, dialog, ipcMain, screen, shell, type IpcMainInvokeEvent, type MenuItemConstructorOptions } from 'electron'
import fs from 'fs/promises'
import path from 'path'
import { fileURLToPath, pathToFileURL } from 'url'
import type { Calls, Command, Outline } from './bridge'
import { checkB2, upload } from './b2'
import { keepReachable, look, newBounds, onScreen, readSession, writeSession, type Remembered } from './session'
import { makePalette } from './palette'
import { addContextMenu } from './contextmenu'
import { follow, noteTimes, readNotes, readVault } from './vault'
import { forgetKeys, missing, readKeys, status, storeKeys } from './keys'

const DEV = process.env.FOOLSCAP_DEV // address of a running `vite` server
const isMac = process.platform === 'darwin'
const FILTERS = [{ name: 'Markdown', extensions: ['md', 'markdown', 'txt'] }]

/** Per window: the file it holds, the files it may touch, and whether it may close. */
interface State extends Remembered { allowed: Set<string>; mayClose: boolean; first: boolean; name: string; outline?: Outline; goTo?: string }
const windows = new Map<BrowserWindow, State>()
/** The windows to bring back at the next start, the front one last. Those that close because the app quits stay in it. */
let session: State[] = []
let sessionTimer: NodeJS.Timeout | undefined
function remember(now = false) {
  clearTimeout(sessionTimer)
  if (now) writeSession(session)
  else sessionTimer = setTimeout(() => writeSession(session), 500)
}
/** The document window used last. */
const front = () => [...windows].find(([, s]) => s === session.at(-1))?.[0]
let quitting = false
let nextId = 1

const real = (p: string) => fs.realpath(p).catch(() => path.resolve(p))

const webPreferences = { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, sandbox: true }

/** The page draws the frame, the title bar and the shadow, which needs a transparent margin. */
const bare = { frame: false, transparent: true, backgroundColor: '#00000000', hasShadow: false, roundedCorners: false, thickFrame: false }
/** Whether the window takes up the whole screen, where it has no frame. */
const filled = (win: BrowserWindow) => win.isMaximized() || win.isFullScreen()

/** Checks a window once it has come to rest: macOS reports every step of a drag, and has no event for its end. */
const resting = new Map<BrowserWindow, NodeJS.Timeout>()
function checkReach(win: BrowserWindow) {
  clearTimeout(resting.get(win))
  resting.set(win, setTimeout(() => { resting.delete(win); keepReachable(win) }, 400))
}

async function openWindow({ file = null, draft, bounds, shape, place, goTo }: Partial<Remembered> & { goTo?: string } = {}) {
  if (file) {
    file = path.resolve(file)
    const target = await real(file)
    for (const [win, s] of windows) {
      if (s.file && (await real(s.file)) === target) {
        win.show()
        if (goTo) win.webContents.send('goTo', goTo)
        return win
      }
    }
    app.addRecentDocument(file)
  }
  const first = windows.size === 0
  const near = front()?.getNormalBounds()
  const win = new BrowserWindow({
    ...(bounds ? onScreen(bounds) : newBounds(near)), minWidth: 420, minHeight: 320,
    title: file ? path.basename(file) : 'Untitled',
    ...bare, webPreferences,
  })
  const state: State = {
    file, allowed: new Set(file ? [file] : []), mayClose: false,
    // The first untitled window continues the last draft; later ones start their own.
    draft: draft ?? (first && !file ? 'main' : `${Date.now()}-${nextId++}`), first, place, goTo,
    name: file ? path.basename(file) : 'Untitled',
  }
  windows.set(win, state)
  session.push(state)
  if (shape === 'maximized') win.maximize()
  else if (shape === 'fullscreen') win.setFullScreen(true)
  else if (shape === 'minimized') win.minimize()
  Object.assign(state, look(win), shape && { bounds, shape })
  remember(true)
  // While the app quits, windows that go away move the others to the front.
  let wasFilled = filled(win)
  const looked = () => {
    if (win.isDestroyed()) return
    checkReach(win)
    if (filled(win) !== wasFilled) win.webContents.send('command', (wasFilled = !wasFilled) ? 'filled' : 'framed')
    if (!quitting) { Object.assign(state, look(win)); remember() }
  }
  for (const e of ['resize', 'move', 'maximize', 'unmaximize', 'minimize', 'restore', 'enter-full-screen', 'leave-full-screen']) win.on(e as 'resize', looked)
  win.on('focus', () => { if (!quitting) { session = [...session.filter(s => s !== state), state]; remember(); sendOutline(); listDocuments() } })
  if (file) win.setRepresentedFilename(file)
  // The Window menu has a list of its own.
  if (isMac) win.excludedFromShownWindowsMenu = true
  win.on('closed', () => {
    windows.delete(win)
    // Except on macOS, closing the last window quits the app.
    if (!quitting && (isMac || windows.size)) session = session.filter(s => s !== state)
    remember(true)
    answerConversion(null)
    sendOutline()
    listDocuments()
    palette.update()
    // The settings and the outline alone do not keep the app running.
    if (!isMac && !windows.size) { settings?.destroy(); palette.destroy() }
  })
  win.on('close', e => {
    if (state.mayClose || win.webContents.isCrashed()) return
    e.preventDefault()
    win.webContents.send('command', quitting ? 'quit' : 'close')
  })
  load(win)
  listDocuments()
  palette.update()
  return win
}

function load(win: BrowserWindow, hash = '') {
  addContextMenu(win)
  win.webContents.on('will-navigate', e => e.preventDefault())
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^(https?|mailto):/i.test(url)) shell.openExternal(url)
    return { action: 'deny' }
  })
  if (DEV) win.loadURL(DEV + (hash && '#' + hash))
  else win.loadFile(path.join(__dirname, '../dist/index.html'), { hash })
}

// ---- settings

/** There is one settings window for all documents. The page draws its frame, title bar and shadow. */
let settings: BrowserWindow | null = null
/** Where it goes when it opens: where it was last, or below the button that opened it. */
let settingsAt: { x: number; y: number } | null = null
let settingsPart: 'uploads' | undefined

function openSettings(at?: { x: number; y: number }, part?: 'uploads') {
  if (settings) {
    settings.show()
    if (part) settings.webContents.send('command', part)
    return
  }
  settingsAt ??= at ?? null
  settingsPart = part
  const win = settings = new BrowserWindow({
    width: 305, height: 600, show: false, title: 'Settings',
    ...bare,
    resizable: false, minimizable: false, maximizable: false, fullscreenable: false,
    webPreferences,
  })
  win.on('move', () => { checkReach(win); if (win.isVisible()) { const { x, y } = win.getBounds(); settingsAt = { x, y } } })
  win.on('closed', () => {
    settings = null
    if (!quitting) front()?.focus()
  })
  load(win, 'settings')
}

/** Gives the settings window the size of its contents, and shows it once that is known. */
function fitSettings(win: BrowserWindow, width: number, height: number) {
  const now = win.getBounds(), { x, y } = win.isVisible() ? now : settingsAt ?? now
  const { workArea: a } = screen.getDisplayNearestPoint({ x, y })
  // It moves only if it would reach past the bottom of the screen.
  const top = Math.max(a.y, Math.min(y, a.y + a.height - height))
  const left = win.isVisible() ? x : Math.max(a.x, Math.min(x, a.x + a.width - width))
  win.setBounds({ x: left, y: top, width, height })
  if (win.isVisible()) return
  win.show()
  if (settingsPart) win.webContents.send('command', settingsPart)
}

// ---- the outline

const palette = makePalette({
  create: options => {
    const win = new BrowserWindow({ ...options, ...bare, webPreferences })
    load(win, 'outline')
    return win
  },
  front,
  changed: open => {
    for (const win of windows.keys()) win.webContents.send('command', open ? 'outlined' : 'unoutlined')
    const item = Menu.getApplicationMenu()?.getMenuItemById('outline')
    if (item) item.checked = open
  },
  moved: checkReach,
})
/** The outline of the front document. Until a new one has sent its own, the last one stays. */
function sendOutline() {
  const win = front(), outline = win && windows.get(win)!.outline
  if (!win || outline) palette.send(outline ?? null)
}

let answerConversion = (_n: number | null) => {}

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
  start: async e => { const s = stateOf(e); return { file: s.file, draft: s.draft, first: s.first, place: s.place, filled: filled(winOf(e)), mac: isMac, outline: palette.isOpen(), goTo: s.goTo } },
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
  vault: async (e, known) => { const { file } = stateOf(e); return file ? readVault(file, known) : null },
  notes: async (e, paths) => { const { file } = stateOf(e); return file ? readNotes(file, paths.map(String)) : [] },
  noteTimes: async (e, paths) => { const { file } = stateOf(e); return file ? noteTimes(file, paths.map(String)) : [] },
  follow: async (e, inside, goTo) => {
    const { file } = stateOf(e), note = file && await follow(file, String(inside))
    if (note) await openWindow({ file: note, goTo: String(goTo) || undefined })
  },
  newWindow: async (_e, draft) => {
    if (!draft) { await openWindow(); return }
    await restored
    if (!session.some(s => s.draft === draft)) await openWindow({ draft: String(draft) })
  },
  place: async (e, place) => { stateOf(e).place = place; remember() },
  title: async (e, name, edited) => {
    const win = winOf(e)
    stateOf(e).name = String(name)
    win.setTitle(edited && !isMac ? `${name} (edited)` : name)
    win.setDocumentEdited(!!edited)
    listDocuments()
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
    palette.leave(false)
    // Windows that had already closed are not coming back.
    const open = new Set(windows.values())
    session = session.filter(s => open.has(s))
    remember()
    listDocuments()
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
  minimize: async e => winOf(e).minimize(),
  maximize: async e => toggleMaximized(winOf(e)),
  resize: async (e, width, height) => {
    const win = winOf(e), [w, h] = win.getMinimumSize()
    win.setSize(Math.max(w, Math.round(width)), Math.max(h, Math.round(height)))
  },
  menu: async (e, x, y) => Menu.getApplicationMenu()?.popup({ window: winOf(e), x: Math.round(x), y: Math.round(y) }),
  settings: async (e, at, part) => {
    const { x, y } = winOf(e).getContentBounds()
    openSettings(at && { x: Math.round(x + at.x), y: Math.round(y + at.y) }, part)
  },
  fit: async (e, width, height) => { if (winOf(e) === settings) fitSettings(settings, Math.round(width), Math.round(height)) },
  front: async () => { const win = front(); return { name: win ? windows.get(win)!.name : '', count: windows.size } },
  convert: async (_e, how) => {
    const win = front()
    if (!win) return null
    answerConversion(null)
    const answer = new Promise<number | null>(r => { answerConversion = r })
    win.webContents.send('command', how)
    return answer
  },
  converted: async (_e, n) => answerConversion(n),
  relay: async (_e, command) => {
    const win = front()
    if (!win) return
    if (command !== 'undo' && command !== 'redo') win.show()
    win.webContents.send('command', command)
  },
  toggleOutline: async () => palette.toggle(),
  outline: async (e, o) => { stateOf(e).outline = o; if (winOf(e) === front()) sendOutline() },
  watchOutline: async () => { const win = front(); return win ? windows.get(win)!.outline ?? null : null },
  outlineReady: async () => palette.ready(),
  jump: async (_e, pos, stay, inside) => {
    const win = front()
    if (!win) return
    if (!stay) win.show()
    if (pos !== null) win.webContents.send('jump', pos, inside)
  },
}
for (const [name, f] of Object.entries(handlers)) ipcMain.handle(name, f as (e: Event, ...args: unknown[]) => unknown)
ipcMain.handle('openDropped', async (_e, file: string) => { if (/\.(md|markdown|txt)$/i.test(file)) await openWindow({ file }) })

function toggleMaximized(win: BrowserWindow) {
  if (win.isFullScreen()) win.setFullScreen(false)
  else if (win.isMaximized()) win.unmaximize()
  else if (win.isMaximizable()) win.maximize()
}

/** The names of the open documents, in the order they were opened. Those that share a name also have their folder. */
function documentLabels() {
  const list = [...windows.values()]
  return list.map(({ name, file }) => {
    const shared = file && list.filter(s => s.name === name).length > 1
    // A single & would underline the next letter.
    return (shared ? `${name} – ${path.basename(path.dirname(file))}` : name).replace(/&/g, '&&')
  })
}
let listed = ''
/** Keeps the Window menu’s list up to date. Items cannot be taken out of a menu, so a change of names builds a new one. */
function listDocuments() {
  if (quitting) return
  if (JSON.stringify(documentLabels()) !== listed) buildMenu()
  const menu = Menu.getApplicationMenu(), used = front()
  for (const win of windows.keys()) {
    const item = menu?.getMenuItemById(`document-${win.id}`)
    if (item) item.checked = win === used
  }
}
function showDocument(win: BrowserWindow) {
  if (win.isMinimized()) win.restore()
  win.show()
  // The click has toggled the check mark, also where the document in use stays the same.
  listDocuments()
}

function buildMenu() {
  const labels = documentLabels()
  listed = JSON.stringify(labels)
  const documents = [...windows.keys()].map((win, i): MenuItemConstructorOptions => ({
    id: `document-${win.id}`, label: labels[i], type: 'checkbox', checked: win === front(), click: () => showDocument(win),
  }))
  const list: MenuItemConstructorOptions[] = documents.length ? [{ type: 'separator' }, ...documents] : []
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
        {
          label: 'Settings…', accelerator: 'CmdOrCtrl+,',
          // The page knows where its button is.
          click: () => { const win = front(); settings || !win ? openSettings() : win.webContents.send('command', 'setup') },
        },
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
    { label: 'View', submenu: [{ id: 'outline', label: 'Outline', type: 'checkbox', checked: palette.isOpen(), accelerator: 'CmdOrCtrl+Shift+O', click: () => palette.toggle() }, { type: 'separator' }, { role: 'togglefullscreen' }, ...(app.isPackaged ? [] : [{ role: 'reload' as const }, { role: 'toggleDevTools' as const }])] },
    // The system’s own items for these do nothing in a window without a system title bar.
    isMac ? {
      role: 'window',
      submenu: [
        { label: 'Minimize', accelerator: 'Cmd+M', click: () => { const win = BrowserWindow.getFocusedWindow(); if (win?.isMinimizable()) win.minimize() } },
        { label: 'Zoom', click: () => { const win = BrowserWindow.getFocusedWindow(); if (win && windows.has(win)) toggleMaximized(win) } },
        { type: 'separator' }, { role: 'front' }, ...list,
      ],
    } : { label: 'Window', submenu: [{ role: 'minimize' }, { role: 'zoom' }, { role: 'close' }, ...list] },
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
    palette.recall()
    buildMenu()
    // A screen that was unplugged or changed its size.
    for (const e of ['display-removed', 'display-metrics-changed']) screen.on(e as 'display-removed', () => BrowserWindow.getAllWindows().forEach(checkReach))
    // The packaged app has its own icon; in development it would be Electron's.
    if (!app.isPackaged) app.dock?.setIcon(path.join(__dirname, '../build/icon.png'))
    ready = true
    const list = [...waiting, ...fromArgs(process.argv, process.cwd())]
    for (const w of readSession()) await openWindow(w)
    done()
    for (const file of list) await openWindow({ file })
    if (!windows.size) await openWindow()
    if (palette.isOpen()) palette.show()
  })
}
app.on('activate', () => { if (ready && !windows.size) openWindow() })
app.on('before-quit', () => { quitting = true; palette.leave(true) })
app.on('window-all-closed', () => { if (!isMac || quitting) app.quit() })
