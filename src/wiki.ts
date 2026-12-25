/** Links between files as Obsidian writes them: `[[file]]`, `[[file#heading|text to show]]`, and
 * `![[file]]` to show the file itself. What they say, and which file they mean. No DOM. */

/** Followed by a parenthesis, it is an ordinary link around a text in brackets. */
export const WIKI = /^!?\[\[(?=[^[\]\n|]*[^\s[\]|])[^[\]\n]+\]\](?!\()/

export interface Wiki {
  embed: boolean
  /** The file, as written. Empty for a place in the same file. */
  target: string
  /** The heading, or `^` and the name of a block. */
  sub: string
  /** The text after `|`. */
  alias: string
  /** Where the text to show starts, as an offset. It ends before the last two brackets. */
  shown: number
}

export function readWiki(s: string): Wiki | null {
  const m = WIKI.exec(s)
  if (!m) return null
  const start = s[0] === '!' ? 3 : 2, end = m[0].length - 2
  // In a table, the bar is written as \|.
  const bar = /\\?\|/.exec(m[0]), at = bar?.index ?? end
  const alias = bar ? m[0].slice(at + bar[0].length, end) : ''
  const link = m[0].slice(start, at), hash = link.indexOf('#')
  return {
    embed: start === 3, alias,
    target: (hash < 0 ? link : link.slice(0, hash)).trim(),
    sub: hash < 0 ? '' : link.slice(link.lastIndexOf('#') + 1).trim(),
    shown: alias.trim() ? at + bar![0].length : start,
  }
}

export const isNote = (path: string) => /\.(md|markdown|txt)$/i.test(path)
export const isImage = (path: string) => /\.(avif|bmp|gif|jpe?g|png|svg|webp)$/i.test(path)

/** Upper and lower case count as the same, and so do both ways of writing an accented letter. */
const fold = (s: string) => s.normalize('NFC').toLowerCase()
export const baseName = (path: string) => path.slice(path.lastIndexOf('/') + 1)
export const folderOf = (path: string) => path.slice(0, path.lastIndexOf('/') + 1)
export const encodePath = (path: string) => path.split('/').map(encodeURIComponent).join('/')
export const withoutMd = (path: string) => path.replace(/\.md$/i, '')

export class Vault {
  /** Files by name, without their folders. */
  private readonly named = new Map<string, string[]>()
  /** `base` is the address of the vault and `here` the file that is open. All paths are relative to the vault. */
  constructor(readonly base: string, readonly files: readonly string[], readonly here: string) {
    for (const f of files) {
      const name = fold(baseName(f)), all = this.named.get(name)
      if (all) all.push(f)
      else this.named.set(name, [f])
    }
  }

  /** The file that a link in the file `from` means. A name is enough if it is the only one, and part of the path if that is. */
  resolve(target: string, from = this.here): string | undefined {
    if (!target) return from
    let path = fold(target), exact = false
    if (/^\.\.?\//.test(path)) {
      const parts = fold(folderOf(from)).split('/').slice(0, -1)
      for (const p of path.split('/')) {
        if (p === '..') { if (!parts.length) return undefined; parts.pop() }
        else if (p !== '.') parts.push(p)
      }
      path = parts.join('/')
      exact = true
    } else if (path[0] === '/') { path = path.slice(1); exact = true }
    for (const p of [path, path + '.md']) {
      const all = this.named.get(baseName(p)) ?? []
      const same = all.find(f => fold(f) === p)
      if (same || exact) { if (same) return same; continue }
      const fits = all.filter(f => fold(f).endsWith('/' + p))
      if (fits.length < 2) { if (fits.length) return fits[0]; continue }
      // Of several, one below the folder of the document comes first, and then the one with the shortest path.
      const folder = folderOf(from), near = fits.filter(f => f.startsWith(folder))
      return (near.length ? near : fits).reduce((a, b) => b.length < a.length ? b : a)
    }
  }

  /** What to write in a link to a file: its name, or if there are several with that name, its path. */
  linkTo(file: string): string {
    return withoutMd(this.named.get(fold(baseName(file)))!.length > 1 ? file : baseName(file))
  }

  url(file: string) { return this.base + encodePath(file) }
}

const plain = (s: string) => fold(s).normalize('NFD').replace(/\p{M}/gu, '').replace(/[‘’]/g, "'").replace(/[“”]/g, '"')
const folded = new WeakMap<Vault, { file: string; path: string; name: string }[]>()

/** The files whose name or path matches what has been typed, best ones first. */
export function suggest(vault: Vault, typed: string, most = 50): string[] {
  let all = folded.get(vault)
  if (!all) folded.set(vault, all = vault.files.map(file => { const path = plain(withoutMd(file)); return { file, path, name: baseName(path) } }))
  const query = plain(typed.trim()), words = query.split(/\s+/)
  const found: { file: string; name: string; rank: number }[] = []
  for (const { file, path, name } of all) {
    if (file === vault.here) continue
    const at = name.indexOf(query)
    const rank = at === 0 ? (name === query ? 0 : 1)
      : at > 0 ? (/[\p{L}\p{N}]/u.test(name[at - 1]) ? 3 : 2)
      : words.every(w => name.includes(w)) ? 4 : words.every(w => path.includes(w)) ? 5 : inOrder(query, name) ? 6 : -1
    // Notes go before pictures and other files.
    if (rank >= 0) found.push({ file, name, rank: rank * 2 + (isNote(file) ? 0 : 1) })
  }
  const order = new Intl.Collator('en', { numeric: true })
  return found.sort((a, b) => a.rank - b.rank || (query ? a.name.length - b.name.length : 0) || order.compare(a.name, b.name)).slice(0, most).map(f => f.file)
}

/** Whether all letters occur in this order. */
function inOrder(letters: string, text: string): boolean {
  let at = 0
  for (const c of letters) {
    if (c === ' ') continue
    at = text.indexOf(c, at) + 1
    if (!at) return false
  }
  return true
}

/** A heading as links write it, without the characters that they cannot contain. */
export const headingKey = (s: string) => fold(s).replace(/[#|^:%[\]*_`~=\\]+/g, ' ').replace(/\s+/g, ' ').trim()
