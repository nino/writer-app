/** Remembers the open windows, so that the next start can bring them back. */
import { app, screen, type BrowserWindow, type Rectangle } from 'electron'
import fs from 'fs'
import path from 'path'
import type { Place } from './bridge'

export interface Remembered {
  file: string | null
  /** Where the page keeps the text while it is not in a file. */
  draft: string
  bounds?: Rectangle
  shape?: 'maximized' | 'fullscreen' | 'minimized'
  place?: Place
}

const store = () => path.join(app.getPath('userData'), 'session.json')

export function readSession(): Remembered[] {
  try {
    const list = JSON.parse(fs.readFileSync(store(), 'utf8')) as Remembered[]
    return list.filter(w => typeof w.draft === 'string' && (w.file === null || typeof w.file === 'string'))
  } catch { return [] }
}

export function writeSession(windows: Remembered[]) {
  const list = windows.map(({ file, draft, bounds, shape, place }): Remembered => ({ file, draft, bounds, shape, place }))
  try {
    // Renaming means a crash halfway cannot leave a broken file.
    fs.writeFileSync(store() + '.new', JSON.stringify(list))
    fs.renameSync(store() + '.new', store())
  } catch (e) { console.error('The open windows could not be remembered:', e) }
}

export function look(win: BrowserWindow): Pick<Remembered, 'bounds' | 'shape'> {
  return { bounds: win.getNormalBounds(), shape: win.isFullScreen() ? 'fullscreen' : win.isMaximized() ? 'maximized' : win.isMinimized() ? 'minimized' : undefined }
}

/** Bounds for a new window: all of it on the screen, as large as the one used last, and a little below and to the right of it.
 * macOS does not see to this itself for windows without a system title bar, and even lets their top go behind the menu bar. */
export function newBounds(near?: Rectangle): Rectangle {
  const { workArea: a } = near ? screen.getDisplayMatching(near) : screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
  const width = Math.min(near?.width ?? 980, a.width), height = Math.min(near?.height ?? 1040, a.height)
  if (!near) {
    return { width, height, x: a.x + Math.round((a.width - width) / 2), y: a.y + Math.round((a.height - height) / 2) }
  }
  // At the right edge the windows go on straight down. At the bottom they first get a little lower, then start again at the top.
  const x = Math.max(a.x, Math.min(near.x + 24, a.x + a.width - width))
  let y = Math.max(a.y, near.y + 24)
  const room = a.y + a.height - y
  if (room < Math.min(600, height)) y = a.y
  return { x, y, width, height: y === a.y ? height : Math.min(height, room) }
}

/** Moves a window back if its title bar has gone where the mouse cannot reach it. */
export function keepReachable(win: BrowserWindow) {
  if (win.isDestroyed() || !win.isVisible() || win.isMinimized() || win.isMaximized() || win.isFullScreen()) return
  const b = win.getBounds()
  if (reachable(b)) return
  const { workArea: a } = screen.getDisplayMatching({ ...b, height: BAR })
  win.setBounds({
    ...b,
    x: Math.max(a.x + 100 - b.width, Math.min(b.x, a.x + a.width - 100)),
    y: Math.max(a.y, Math.min(b.y, a.y + a.height - BAR)),
  })
}

/** Height that has to be left for the title bar. */
const BAR = 40
/** Partly outside is fine as long as the title bar can be reached. */
const reachable = (b: Rectangle) => screen.getAllDisplays().some(({ workArea: a }) =>
  Math.min(b.x + b.width, a.x + a.width) - Math.max(b.x, a.x) >= 100 && b.y >= a.y - 1 && b.y <= a.y + a.height - BAR)

/** The same bounds, moved and shrunk if needed so that all of the window is on a screen that is there now. */
export function onScreen(b: Rectangle): Rectangle {
  if (reachable(b)) return b
  const { workArea: a } = screen.getDisplayMatching(b)
  const width = Math.min(b.width, a.width), height = Math.min(b.height, a.height)
  return { width, height, x: Math.max(a.x, Math.min(b.x, a.x + a.width - width)), y: Math.max(a.y, Math.min(b.y, a.y + a.height - height)) }
}
