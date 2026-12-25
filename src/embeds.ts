/** Notes that are shown inside the document, for `![[note]]`.
 *
 * Their lines become units like those of the document itself, so that they are measured, broken
 * into pages, numbered and printed in the same way. They stand directly in front of the unit for
 * the line with the link, and take up no text: all of them start where that line does. */
import { Text } from '@codemirror/state'
import type { Metrics } from './settings'
import { DocInput, frontMatter, parser, section, topBlocks } from './markdown'
import { readUnits, type Unit } from './units'
import { getVault, linked, noteText } from './vault'
import { baseName, isNote, readWiki, withoutMd, type Vault } from './wiki'

/** The note that some lines come from, and those that it is embedded in itself. Empty for the document. */
export type Origin = readonly string[]
/** Notes inside notes inside notes, and so on. */
const DEEPEST = 8

interface Known { units: Unit[]; vault: Vault; m: Metrics; /** All notes it was made from. */ texts: Map<string, string | null | undefined> }
const known = new Map<string, Known>()
/** The notes read for the embeds that are being put together. */
const open: Map<string, string | null | undefined>[] = []
/** Footnotes of different notes can have the same label, and the same note can be embedded twice. */
let scopes = 0

/** The lines of an embedded note, or a message if it cannot be shown. */
export function embedded(source: string, origin: Origin, m: Metrics): Unit[] | string {
  const link = readWiki(source.trim())!, vault = getVault(), name = link.target || link.sub
  if (vault === undefined) return `Loading ${name}…`
  if (!vault) return `${name} can only be shown in the desktop app, once this document is saved in a folder with it.`
  const path = linked(link, origin.at(-1))
  if (!path) return `There is no file “${name}”.`
  if (!isNote(path)) return `${baseName(path)} can’t be shown here.`
  if (path === vault.here || origin.includes(path) || origin.length >= DEEPEST) return `“${name}” contains this text itself.`

  const key = [link.sub, ...origin, path].join('\n')
  let k = known.get(key)
  if (!k || k.vault !== vault || k.m !== m || ![...k.texts].every(([p, t]) => noteText(p) === t)) {
    const texts = new Map([[path, noteText(path)]])
    open.push(texts)
    const units = read(texts.get(path), link.sub, [...origin, path], m)
    open.pop()
    if (typeof units === 'string') { for (const o of open) texts.forEach((t, p) => o.set(p, t)); return units === '' ? `Loading ${name}…` : units }
    known.set(key, k = { units, vault, m, texts })
  }
  for (const o of open) k.texts.forEach((t, p) => o.set(p, t))
  if (!k.units.length) return `${withoutMd(baseName(path))} is empty.`
  const scope = `${++scopes}:`
  return k.units.map(u => u.box?.label !== undefined || u.info?.inline.notes ? { ...u, scope: scope + (u.scope ?? '') } : u)
}

function read(text: string | null | undefined, sub: string, origin: Origin, m: Metrics): Unit[] | string {
  const path = origin.at(-1)!, name = withoutMd(baseName(path))
  if (text === undefined) return ''
  if (text === null) return `${name} can’t be read.`
  const doc = Text.of(text.trimEnd().split('\n')), front = frontMatter(doc)
  const blocks = topBlocks(parser.parse(new DocInput(doc, front ? [front] : [])))
  let from = 0, to = doc.length
  if (sub) {
    const part = section(doc, blocks, sub)
    if (!part) return `There is no “${sub.replace(/^\^/, '')}” in ${name}.`
    ;({ from, to } = part)
  } else if (front) from = Math.min(front.to + 1, doc.length)
  // Empty lines at the start would only leave a gap.
  while (from < to && !doc.lineAt(from).text.trim()) from = doc.lineAt(from).to + 1
  if (from >= to) return []
  const units = readUnits(doc, blocks.filter(b => b.from >= from && b.from <= to), from, to, [], { open: null, front: null }, m, origin)
  return units.map(u => ({ ...u, len: -1, virtual: true, source: u.source ?? path }))
}
