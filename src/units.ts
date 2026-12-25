/** Turns source lines into units: one per line, or one per box. A unit does not
 * know where it is in the document, so it can be kept when text before it changes. */
import type { Text } from '@codemirror/state'
import type { Metrics } from './settings'
import type { Flow } from './paginate'
import { embedded, type Origin } from './embeds'
import { NOTE, noteLabel, readStructure, readPrefix, readInline, countWords, type Block, type Inline, type BoxType, type Prefix, type LineCtx, type BoxRange, type Span } from './markdown'

export interface Box {
  type: BoxType
  html: string
  /** Of a footnote. */
  label?: string
  lines?: number
  /** Of an embedded note: the line with the link. */
  link?: string
}

/** What is known about a line of text. Shared between identical lines. */
export interface Info {
  /** Number of typeset lines, 0 until measured. */
  n: number
  words: number
  inline: Inline
  /** Offsets at which typeset lines 2, 3, … start. Measured on demand. */
  breaks?: number[]
  /** Extra word spacing for each typeset line of justified text, in pixels. Negative where spaces are narrower than usual. */
  spacing?: number[]
  /** The breaks that fall inside a word and need a hyphen. */
  hyphens?: number[]
}

export type Kind = 'p' | 'h' | 'code' | 'fence' | 'hr' | 'dim' | 'empty' | 'sep' | 'tail' | 'box'

/** Never changed after creation; measuring makes a new one. */
export interface Unit extends Flow {
  /** Length of the source. -1 for the lines of embedded notes, which are not in the document. */
  len: number
  kind: Kind
  cls: string
  indent: number
  quote: number
  /** First-line indent in pixels. */
  first: number
  justify: boolean
  prefix: Prefix
  /** The source text. */
  text: string
  /** False while `n` or `h` is only an estimate. */
  ready: boolean
  info?: Info
  /** Range of the surrounding code block, relative to the start of the unit. */
  group?: Span
  box?: Box
  /** Number of words, for boxes that count. */
  words?: number
  /** Of a footnote, 0 if nothing refers to it. */
  number?: number
  /** Of the footnotes referred to, 0 for those that do not exist. */
  numbers?: number[]
  /** Under which `info` is kept, for lines that refer to footnotes. */
  key?: string
  /** Part of an embedded note. */
  virtual?: boolean
  /** The path of that note, or of the one inside it that the line comes from. */
  source?: string
  /** Tells the footnotes of embedded notes apart. */
  scope?: string
  /** How many units in front of this one belong to the note it embeds. */
  embeds?: number
}

const NO_PREFIX: Prefix = { length: 0, bullet: '', task: -1 }
const NO_INLINE: Inline = { marks: [], hides: [] }

let cache = new Map<string, Info>()
let chars = 0
/** Forgets the measurements, but not what the text says. */
export const clearInfo = () => {
  const old = cache
  cache = new Map()
  for (const [k, { words, inline }] of old) cache.set(k, { n: 0, words, inline })
}

export interface OpenBox extends Span { h: number; box: Box; breakAfter?: boolean }

export const isNote = (u?: Unit) => u?.box?.type === 'footnote'

/** Reads the source lines from `from` to `to`. `before` are the units in front of them, and `origin` says which embedded note this is. */
export function readUnits(doc: Text, blocks: readonly Block[], from: number, to: number, before: readonly Unit[], special: { open: OpenBox | null; front: Span | null }, m: Metrics, origin: Origin = []): Unit[] {
  const { lines, boxes } = readStructure(blocks, doc)
  const { open, front } = special
  if (front) boxes.push({ ...front, type: 'front matter' })
  if (open) boxes.push({ from: open.from, to: open.to, type: open.box.type })
  const boxAt = new Map<number, BoxRange>()
  for (const b of boxes) boxAt.set(b.from, b)

  const units: Unit[] = []
  const at = (i: number): Unit | undefined => i < 0 ? before[before.length + i] : units[i]
  let number = doc.lineAt(from).number, pos = from, blanks = 0, skip = -1
  const last = doc.lineAt(to).number
  for (const text of doc.iterLines(number, last + 1)) {
    const start = pos, end = pos + text.length, n = number
    pos = end + 1
    number++
    if (start <= skip) continue
    const b = boxAt.get(start)
    if (b) {
      skip = b.to
      blanks = 0
      if (b.type === 'footnote') {
        // Paragraphs around a footnote are spaced as if it were not there.
        const sep = units[units.length - 1]
        if (sep?.kind === 'sep') units[units.length - 1] = close(sep)
        const text = doc.sliceString(b.from, b.to), label = NOTE.exec(text), mine = open?.from === b.from
        const box = mine ? open.box : { type: b.type, html: '', label: noteLabel(label![1]), lines: Math.ceil((text.length * m.note.size * 0.46) / m.contentW) }
        units.push({ ...boxUnit(mine ? '' : text, b.to - b.from, box, 0), words: countWords(text), ready: mine })
        continue
      }
      if (b.type === 'embed') {
        const mine = open?.from === b.from, link = mine ? open.box.link! : doc.sliceString(b.from, b.to)
        // While the link is being edited, the note it led to stays.
        const inner = embedded(link, origin, m), box: Box = { type: b.type, html: '', link }
        if (typeof inner !== 'string') {
          for (const u of inner) units.push(u)
          units.push({ ...boxUnit('', b.to - b.from, box, 0), type: 'sep', embeds: inner.length })
        } else units.push(mine ? boxUnit('', b.to - b.from, open.box, open.h) : { ...boxUnit(inner, b.to - b.from, box, 2 * m.line), ready: false })
        continue
      }
      if (open && b.from === open.from) {
        units.push({ ...boxUnit('', b.to - b.from, open.box, open.h), breakAfter: open.breakAfter })
      } else {
        const ghost = b.type === 'comment' || b.type === 'page break'
        units.push({ ...boxUnit(ghost ? '' : doc.sliceString(b.from, b.to), b.to - b.from, { type: b.type, html: '' }, ghost ? 0 : 6 * m.line), breakAfter: b.type === 'page break', ready: ghost })
      }
      continue
    }
    const c = lines.get(n)
    if (!c || (c.kind === 'p' && !/\S/.test(text))) {
      // Blank lines alternate between the space that separates two paragraphs and an empty paragraph.
      const prev = at(units.length - 1)
      const lead = !prev || (prev.kind === 'empty' && blanks === 0)
      const kind: Kind = lead ? 'empty' : blanks % 2 ? 'empty' : end === doc.length ? 'tail' : 'sep'
      if (!lead) blanks++
      units.push(blank(text.length, kind, m))
      continue
    }
    blanks = 0
    let first = 0
    if (m.firstLine && c.kind === 'p' && !c.quote && !c.list && (c.para < 0 || c.para >= start)) {
      // The first paragraph after a heading, list, table or empty line starts flush left.
      const sep = units[units.length - 1]
      let i = units.length - 2
      while (isNote(at(i)) || (at(i)?.kind === 'sep' && isNote(at(i + 1)))) i--
      const prev = at(i)
      if (sep?.kind === 'sep' && prev?.kind === 'p' && !prev.indent) {
        first = m.firstLine
        units[units.length - 1] = close(sep)
      }
    }
    units.push(lineUnit(start, end, text, c, doc, m, first))
  }
  return units
}

const close = (sep: Unit): Unit => ({ ...sep, h: 0, cls: 'u u-sep u-close' })

function boxUnit(text: string, len: number, box: Box, h: number): Unit {
  return { type: 'block', kind: 'box', len, box, h, n: 0, lh: 0, padTop: 0, cls: '', indent: 0, quote: 0, first: 0, justify: false, prefix: NO_PREFIX, text, ready: true }
}

function blank(len: number, kind: Kind, m: Metrics): Unit {
  return {
    type: kind === 'empty' ? 'lines' : 'sep', kind, len, n: 1, lh: m.line, padTop: 0, h: kind === 'sep' ? m.sep : 0,
    cls: `u u-${kind}`, indent: 0, quote: 0, first: 0, justify: false, prefix: NO_PREFIX, text: '', ready: true,
  }
}

const estimate = (length: number, indent: number, m: Metrics) => Math.max(1, Math.ceil((length * m.fontSize * 0.46) / (m.contentW - indent)))

function lineUnit(from: number, to: number, text: string, c: LineCtx, doc: Text, m: Metrics, first: number): Unit {
  const prefix = readPrefix(text, c)
  const indent = c.quote * m.quoteIndent + c.list * m.listIndent
  const name = c.kind === 'h' ? `h${c.level}` : c.kind
  const plain = c.kind === 'code' || c.kind === 'fence' || c.kind === 'dim' || c.kind === 'hr'
  const read = () => plain ? NO_INLINE
    : readInline(c.tree, (a, b) => doc.sliceString(c.base + a, c.base + b), from + prefix.length - c.base, to - c.base, from - c.base)
  // Marks that come from another line are not evident from this line's text, so they join the key.
  const crossing = c.crossed ? read() : undefined
  const key = `${name}|${indent}|${first}|${prefix.length}|${crossing ? JSON.stringify(crossing) : ''}|${text}`
  let info = cache.get(key)
  if (!info) {
    info = { n: 0, inline: crossing ?? read(), words: plain ? 0 : countWords(text.slice(prefix.length)) }
    if ((chars += text.length) > 10_000_000) { cache.clear(); chars = text.length }
    cache.set(key, info)
  }
  const head = c.kind === 'h' ? m.heads[c.level - 1] : null
  return {
    type: 'lines', kind: c.kind, len: to - from, text, info, prefix, indent, quote: c.quote, first, justify: m.justify && c.kind === 'p',
    group: c.group && { from: c.group.from - from, to: c.group.to - from },
    // Until it is measured, a guess from the average width of a character.
    n: info.n || estimate(text.length - prefix.length, indent, m),
    ready: info.n > 0, h: 0,
    lh: head ? head.line : c.kind === 'fence' ? Math.round(m.line / 2) : m.line,
    padTop: head ? head.padTop : 0,
    keepNext: !!head,
    cls: `u u-${name}` + (c.quote ? ' u-quote' : ''),
    ...(info.inline.notes && { key }),
  }
}

/** The same line with other footnote numbers. A reference without a footnote stays as it is written. */
export function renumber(u: Unit, numbers: number[], m: Metrics): Unit {
  const key = `${u.key}|${numbers}`
  let info = cache.get(key)
  if (!info) {
    const { marks, hides, notes } = u.info!.inline
    const inline: Inline = { marks: marks.filter(k => k.cls !== 't-note'), hides: hides.filter(h => h.text === undefined), notes }
    notes!.forEach(({ from, to }, i) => {
      if (!numbers[i]) return
      inline.marks.push({ from, to, cls: 't-note' })
      inline.hides.push({ from, to, near: from, far: to, text: String(numbers[i]) })
    })
    inline.hides.sort((x, y) => x.from - y.from || x.to - y.to)
    cache.set(key, info = { n: 0, words: u.info!.words, inline })
  }
  return { ...u, info, numbers, n: info.n || estimate(u.text.length - u.prefix.length, u.indent, m), ready: info.n > 0 }
}
