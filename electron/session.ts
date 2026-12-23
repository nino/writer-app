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

/** The same bounds, moved and shrunk if needed so that all of the window is on a screen that is there now. */
export function onScreen(b: Rectangle): Rectangle {
  // Partly outside is fine as long as the title bar can be reached.
  const reachable = screen.getAllDisplays().some(({ workArea: a }) =>
    Math.min(b.x + b.width, a.x + a.width) - Math.max(b.x, a.x) >= 100 && b.y >= a.y - 1 && b.y <= a.y + a.height - 40)
  if (reachable) return b
  const { workArea: a } = screen.getDisplayMatching(b)
  const width = Math.min(b.width, a.width), height = Math.min(b.height, a.height)
  return { width, height, x: Math.max(a.x, Math.min(b.x, a.x + a.width - width)), y: Math.max(a.y, Math.min(b.y, a.y + a.height - height)) }
}
