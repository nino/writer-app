/** The vault that a document belongs to: the closest folder around it that Obsidian keeps
 * its settings in (`.obsidian`), or else just the folder the document is in. */
import { shell } from 'electron'
import fs from 'fs/promises'
import path from 'path'
import { pathToFileURL } from 'url'
import type { NoteText, VaultInfo } from './bridge'

interface Listing { root: string; files: string[]; known: Set<string>; id: string }

const exists = (p: string) => fs.stat(p).then(() => true, () => false)

async function rootOf(file: string): Promise<{ root: string; whole: boolean }> {
  const folder = path.dirname(file)
  for (let at = folder; ; at = path.dirname(at)) {
    if (await exists(path.join(at, '.obsidian'))) return { root: at, whole: true }
    if (at === path.dirname(at)) return { root: folder, whole: false }
  }
}

/** Paths of all files, relative to the root and with `/` between folders. Like Obsidian, it leaves out names that start with a dot. */
async function list(root: string, whole: boolean): Promise<string[]> {
  const out: string[] = []
  const walk = async (folder: string, inside: string, above: readonly string[]) => {
    const entries = await fs.readdir(folder, { withFileTypes: true }).catch(() => [])
    await Promise.all(entries.map(async e => {
      if (e.name.startsWith('.')) return
      const full = path.join(folder, e.name), rel = inside + e.name
      let isFile = e.isFile(), isFolder = e.isDirectory(), next = above
      if (e.isSymbolicLink()) {
        const [s, real] = await Promise.all([fs.stat(full).catch(() => null), fs.realpath(full).catch(() => full)])
        isFile = !!s?.isFile()
        // A link to a folder that it is itself in would go on forever.
        isFolder = !!s?.isDirectory() && !above.some(a => a === real || a.startsWith(real + path.sep))
        next = [...above, real]
      }
      if (isFile) out.push(rel)
      else if (isFolder && whole) await walk(full, rel + '/', next)
    }))
  }
  await walk(root, '', [await fs.realpath(root).catch(() => root)])
  return out.sort()
}

const listings = new Map<string, Listing>()
/** Windows of the same vault often ask at the same time. */
const reading = new Map<string, Promise<Listing>>()
let nextId = 1

function listing(root: string, whole: boolean): Promise<Listing> {
  let p = reading.get(root)
  if (!p) reading.set(root, p = (async () => {
    const files = await list(root, whole), old = listings.get(root)
    if (old && old.files.length === files.length && old.files.every((f, i) => f === files[i])) return old
    const now = { root, files, known: new Set(files), id: String(nextId++) }
    listings.set(root, now)
    return now
  })().finally(() => reading.delete(root)))
  return p
}

/** Which files there are. Leaves them out if they are still those of the listing `known`. */
export async function readVault(file: string, known: string | null): Promise<VaultInfo> {
  const { root, whole } = await rootOf(file)
  const { id, files } = await listing(root, whole)
  const base = pathToFileURL(root).href.replace(/\/?$/, '/')
  return { id, base, here: path.relative(root, file).split(path.sep).join('/'), files: id === known ? null : files }
}

/** The full path of a file in the vault. Anything that is not in its listing is refused. */
async function inVault(file: string, inside: string): Promise<string> {
  const { root, whole } = await rootOf(file)
  const l = listings.get(root) ?? await listing(root, whole)
  if (!l.known.has(inside)) throw new Error('That file is not in the vault.')
  return path.join(root, inside)
}

/** How much text goes to the page at once. */
const AT_ONCE = 300_000

/** Reads notes, at least the first one and as many more as make up a moderate amount of text. */
export async function readNotes(file: string, paths: string[]): Promise<NoteText[]> {
  const out: NoteText[] = []
  let sum = 0
  for (const p of paths) {
    try {
      const full = await inVault(file, p)
      if (!isNote(full)) throw new Error('Not a text file.')
      const { mtimeMs } = await fs.stat(full), text = await fs.readFile(full, 'utf8')
      out.push({ path: p, text, mtime: mtimeMs })
      sum += text.length
    } catch { out.push({ path: p, text: null, mtime: 0 }) }
    if (sum > AT_ONCE) break
  }
  return out
}

/** When each note was changed last, or 0 if it cannot be read. */
export const noteTimes = (file: string, paths: string[]) =>
  Promise.all(paths.map(p => inVault(file, p).then(f => fs.stat(f)).then(s => s.mtimeMs, () => 0)))

const isNote = (p: string) => /\.(md|markdown|txt)$/i.test(p)
/** Files that another program only displays. Anything else might be run. */
const HARMLESS = /\.(avif|bmp|gif|jpe?g|png|svg|webp|pdf|mp3|m4a|wav|ogg|flac|mp4|mov|webm|mkv)$/i

/** The path of a linked note, or null if the file is for another program, which then shows it. */
export async function follow(file: string, inside: string): Promise<string | null> {
  const full = await inVault(file, inside)
  if (isNote(full)) return full
  if (HARMLESS.test(full)) await shell.openPath(full)
  else shell.showItemInFolder(full)
  return null
}
