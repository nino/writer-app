/** The outline window. There is one for all documents; it shows that of the document used last. */
import { app, BrowserWindow, screen, type Rectangle } from 'electron'
import fs from 'fs'
import path from 'path'
import type { Outline } from './bridge'
import { onScreen } from './session'

interface Uses {
  /** Creates a window like the others: without a system frame. */
  create(options: Electron.BrowserWindowConstructorOptions): BrowserWindow
  /** The document it is for. */
  front(): BrowserWindow | undefined
  /** Called when the window opens or closes. */
  changed(open: boolean): void
  moved(win: BrowserWindow): void
}

const store = () => path.join(app.getPath('userData'), 'outline.json')
const isMac = process.platform === 'darwin'

export function makePalette({ create, front, changed, moved }: Uses) {
  let win: BrowserWindow | null = null, ready = false, active = true, timer: NodeJS.Timeout | undefined
  let open = false, bounds: Rectangle | undefined
  const keep = () => {
    clearTimeout(timer)
    try { fs.writeFileSync(store(), JSON.stringify({ open, bounds })) } catch (e) { console.error('The place of the outline could not be remembered:', e) }
  }

  /** Next to a document's window if there is room, or else on top of its right side. */
  const beside = (b?: Rectangle): Rectangle => {
    const { workArea: a } = b ? screen.getDisplayMatching(b) : screen.getPrimaryDisplay()
    const width = 240, height = Math.min(420, a.height)
    if (!b) return { x: a.x + a.width - width - 24, y: a.y + 24, width, height }
    const right = b.x + b.width + 8, left = b.x - width - 8
    const outside = right + width <= a.x + a.width ? right : left >= a.x ? left : null
    return onScreen({ x: outside ?? Math.min(b.x + b.width, a.x + a.width) - width - 40, y: Math.max(a.y, Math.min(b.y + (outside === null ? 90 : 0), a.y + a.height - height)), width, height })
  }

  /** It floats above the documents, but not above other apps: there it goes away until this one is used again. */
  const update = () => {
    if (!win || !ready) return
    const show = active && !!front()
    if (show === win.isVisible()) return
    show ? win.showInactive() : win.hide()
  }
  const activate = (on: boolean) => { active = on; update() }
  if (isMac) {
    app.on('did-become-active', () => activate(true))
    app.on('did-resign-active', () => activate(false))
  } else {
    app.on('browser-window-focus', () => activate(true))
    // The focus may be on its way to another window of the app.
    app.on('browser-window-blur', () => setTimeout(() => activate(!!BrowserWindow.getFocusedWindow()), 200))
  }

  const show = () => {
    if (win) return
    open = true
    ready = false
    const w = win = create({
      ...(bounds ? onScreen(bounds) : beside(front()?.getNormalBounds())), minWidth: 160, minHeight: 140, show: false, title: 'Outline',
      alwaysOnTop: true, skipTaskbar: true, minimizable: false, maximizable: false, fullscreenable: false,
      // So that a click on a heading goes there at once.
      acceptFirstMouse: true,
    })
    const looked = () => {
      if (!ready || w.isDestroyed() || !w.isVisible()) return
      bounds = w.getBounds()
      moved(w)
      clearTimeout(timer)
      timer = setTimeout(keep, 500)
    }
    w.on('move', looked)
    w.on('resize', looked)
    w.on('closed', () => {
      win = null
      if (leaving) return
      open = false
      keep()
      changed(false)
      front()?.focus()
    })
    keep()
    changed(true)
  }
  let leaving = false

  return {
    /** Reads whether and where it was open. */
    recall: () => { try { ({ open, bounds } = JSON.parse(fs.readFileSync(store(), 'utf8'))) } catch { /* the first start */ } },
    isOpen: () => open,
    is: (w: BrowserWindow) => w === win,
    show, update,
    toggle: () => { win ? win.close() : show() },
    ready: () => { ready = true; update() },
    send: (o: Outline | null) => win?.webContents.send('outline', o),
    /** The app is about to quit, or has changed its mind. The next start brings the window back. */
    leave: (on: boolean) => { leaving = on; if (!on && open) show() },
    destroy: () => { leaving = true; win?.destroy() },
  }
}
