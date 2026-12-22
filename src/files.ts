/** Where the document lives. Three cases share one interface:
 * the desktop app (paths), browsers with file access (handles), and other
 * browsers, which can only open and download copies. */

export interface Handle {
  name: string
  /** Address that relative image links start from, if known. */
  base?: string
  read(): Promise<{ text: string; mtime: number }>
  mtime(): Promise<number>
  write(text: string): Promise<number>
  /** Whether the file may be written; `ask` allows showing a permission prompt. */
  ready(ask: boolean): Promise<boolean>
}

interface Desktop {
  start(): Promise<{ file: string | null; draft: string; first: boolean }>
  read(path: string): Promise<{ text: string; mtime: number; base: string }>
  mtime(path: string): Promise<number>
  write(path: string, text: string): Promise<number>
  saveAs(name: string): Promise<{ path: string; base: string } | null>
  open(): Promise<void>
  openDropped(file: File): Promise<void>
  newWindow(draft?: string): Promise<void>
  title(name: string, edited: boolean): Promise<void>
  confirmClose(name: string): Promise<'save' | 'cancel' | 'discard'>
  close(): Promise<void>
  stay(): Promise<void>
  pdf(name: string): Promise<string | null>
  onCommand(f: (name: string) => void): void
}
export const desktop: Desktop | undefined = (window as any).desktop

export const embedded = !desktop && (() => { try { return window.top !== window } catch { return true } })()
export const canUseDisk = !!desktop || (!embedded && 'showSaveFilePicker' in window)

const TYPES = [{ description: 'Markdown', accept: { 'text/markdown': ['.md', '.markdown', '.txt'] } }]
/** The editor works with \n and no byte order mark. */
const clean = (s: string) => s.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
/** Files with Windows line endings get them back when saved. */
const usesCRLF = (s: string) => /\r\n/.test(s) && !/[^\r]\n/.test(s)

export function pathHandle(path: string, base?: string): Handle {
  let crlf = false
  const h: Handle = {
    base,
    name: path.split(/[\\/]/).pop()!,
    async read() {
      const r = await desktop!.read(path)
      h.base = r.base
      crlf = usesCRLF(r.text)
      return { text: clean(r.text), mtime: r.mtime }
    },
    mtime: () => desktop!.mtime(path),
    write: text => desktop!.write(path, crlf ? text.replace(/\n/g, '\r\n') : text),
    ready: async () => true,
  }
  return h
}

function browserHandle(raw: any): Handle {
  let crlf = false
  return {
    name: raw.name,
    async read() {
      const f: File = await raw.getFile(), text = await f.text()
      crlf = usesCRLF(text)
      return { text: clean(text), mtime: f.lastModified }
    },
    mtime: async () => (await raw.getFile()).lastModified,
    async write(text) {
      const w = await raw.createWritable()
      await w.write(crlf ? text.replace(/\n/g, '\r\n') : text)
      await w.close()
      return (await raw.getFile()).lastModified
    },
    async ready(ask) {
      const mode = { mode: 'readwrite' }
      return (await raw.queryPermission(mode)) === 'granted' || (ask && (await raw.requestPermission(mode)) === 'granted')
    },
  }
}

// ---- drafts

export interface Draft { name: string; text: string; dirty: boolean; mtime: number }
const PREFIX = 'foolscap.draft'
let draftKey = PREFIX
export const useDraft = (id: string) => { draftKey = id === 'main' ? PREFIX : `${PREFIX}:${id}` }

export function loadDraft(): Draft | null {
  try { return JSON.parse(localStorage.getItem(draftKey) ?? 'null') } catch { return null }
}
export function storeDraft(d: Draft): boolean {
  try { localStorage.setItem(draftKey, JSON.stringify(d)); return true } catch { return false }
}
export function dropDraft() { try { localStorage.removeItem(draftKey) } catch { /* nothing kept */ } }
/** Untitled drafts of windows that never got to close properly. */
export function strayDrafts(): string[] {
  try { return Object.keys(localStorage).filter(k => /^foolscap\.draft:\d+-\d+$/.test(k)).map(k => k.slice(PREFIX.length + 1)) } catch { return [] }
}

// ---- remembering the open file between browser sessions

const db = () => new Promise<IDBDatabase>((ok, no) => {
  const r = indexedDB.open('foolscap', 1)
  r.onupgradeneeded = () => r.result.createObjectStore('kv')
  r.onsuccess = () => ok(r.result)
  r.onerror = () => no(r.error)
})
async function remember(raw: unknown) {
  try { (await db()).transaction('kv', 'readwrite').objectStore('kv').put(raw, 'handle') } catch { /* private window */ }
}
export const forget = () => { if (canUseDisk && !desktop) remember(null) }
export async function recall(): Promise<Handle | null> {
  if (!canUseDisk || desktop) return null
  try {
    const store = (await db()).transaction('kv').objectStore('kv')
    const raw = await new Promise<any>((ok, no) => {
      const r = store.get('handle')
      r.onsuccess = () => ok(r.result)
      r.onerror = () => no(r.error)
    })
    return raw ? browserHandle(raw) : null
  } catch { return null }
}

// ---- pickers (the desktop app opens files in their own window instead)

const cancelled = (e: unknown) => e instanceof DOMException && e.name === 'AbortError'

export async function pickToOpen(): Promise<Handle | File | null> {
  if (canUseDisk) {
    try {
      const [raw] = await (window as any).showOpenFilePicker({ types: TYPES })
      remember(raw)
      return browserHandle(raw)
    } catch (e) { if (cancelled(e)) return null; throw e }
  }
  return new Promise(ok => {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = '.md,.markdown,.txt,text/markdown,text/plain'
    input.onchange = () => ok(input.files?.[0] ?? null)
    input.oncancel = () => ok(null)
    input.click()
  })
}

export async function pickToSave(name: string): Promise<Handle | null> {
  if (desktop) {
    const r = await desktop.saveAs(name)
    return r && pathHandle(r.path, r.base)
  }
  try {
    const raw = await (window as any).showSaveFilePicker({ suggestedName: name, types: TYPES })
    remember(raw)
    return browserHandle(raw)
  } catch (e) { if (cancelled(e)) return null; throw e }
}

export const readCopy = async (f: File) => clean(await f.text())

export function download(name: string, text: string) {
  const a = document.createElement('a')
  a.href = URL.createObjectURL(new Blob([text], { type: 'text/markdown' }))
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 1000)
}
