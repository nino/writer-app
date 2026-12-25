/** The files around the document, and the texts of the notes embedded in it. The desktop app looks
 * them up. In a browser there are none, so links lead nowhere and only say what they are for. */
import { Vault, type Wiki } from './wiki'
import { desktop } from './files'

/** Undefined until it is known, and null if there is none. */
let vault: Vault | null | undefined = desktop ? undefined : null
export const getVault = () => vault

let id: string | null = null
const notes = new Map<string, { text: string | null; mtime: number }>()
/** Notes that still have to be read. */
const wanted = new Set<string>()

let onChange = () => {}
/** Calls back when links or embedded notes may have to be drawn again. */
export const whenVaultChanges = (f: typeof onChange) => { onChange = f }

/** The text of a note, or null if it cannot be read. Undefined at first, while it is being read. */
export function noteText(path: string): string | null | undefined {
  const note = notes.get(path)
  if (!note) { wanted.add(path); queueMicrotask(read) }
  return note?.text
}

const clean = (s: string) => s.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
let reading: Promise<void> | null = null
/** Reads the wanted notes in portions, so that many long ones do not have to be laid out all at once. */
function read() {
  if (reading || !wanted.size) return
  reading = (async () => {
    while (wanted.size) {
      const got = await desktop!.notes([...wanted])
      if (!got.length) { wanted.clear(); break }
      let changed = false
      for (const { path, text, mtime } of got) {
        const now = text === null ? null : clean(text)
        if (notes.get(path)?.text !== now || !notes.has(path)) changed = true
        notes.set(path, { text: now, mtime })
        wanted.delete(path)
      }
      if (changed) onChange()
      // Notes embedded in these are wanted as soon as they have been laid out.
    }
  })().catch(e => { console.warn('Embedded notes could not be read:', e); wanted.clear() }).finally(() => { reading = null })
}

/** Whether embedded notes are still to come. */
export const expecting = () => vault === undefined || !!reading || wanted.size > 0

/** Resolves once all embedded notes are there, for printing. */
export async function notesRead() {
  await looking
  while (reading) { await reading; await Promise.resolve() }
}

let looking: Promise<void> = Promise.resolve()
/** Looks for files that have come, gone or changed since the last time. */
export function lookAround(): Promise<void> {
  if (!desktop) return looking
  return (looking = looking.then(async () => {
    const paths = [...notes.keys()]
    const [info, times] = await Promise.all([desktop!.vault(id), desktop!.noteTimes(paths)])
    paths.forEach((p, i) => { if (times[i] !== notes.get(p)!.mtime) wanted.add(p) })
    const before = vault
    id = info?.id ?? null
    if (!info) vault = null
    else if (!vault || info.files || vault.here !== info.here || vault.base !== info.base) {
      // The paths of the notes are those of another vault now.
      if (vault && vault.base !== info.base) { notes.clear(); wanted.clear() }
      vault = new Vault(info.base, info.files ?? vault!.files, info.here)
    }
    if (vault !== before) onChange()
    read()
  }).catch(e => { console.warn('The files around the document could not be listed:', e) }))
}

/** The file a link leads to. `source` is the note that contains it, if that is not the open document. */
export const linked = ({ target }: Pick<Wiki, 'target'>, source?: string) => vault?.resolve(target, source)
/** Whether a link certainly leads nowhere. */
export const isBroken = (link: Wiki, source?: string) => !!vault && !linked(link, source)
