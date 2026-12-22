/** Turns the document into measured units, one per source line or per box. */
import type { Text } from '@codemirror/state'
import type { Tree } from '@lezer/common'
import type { Metrics } from './settings'
import type { Flow } from './paginate'
import { readStructure, readPrefix, readInline, countWords, type Inline, type BoxType, type Prefix, type LineCtx } from './markdown'
import { renderBox } from './boxes'

export interface Box { type: BoxType; html: string }

/** What is known about a line of text, independent of where it is. Shared between identical lines. */
export interface Info {
  /** Number of typeset lines, 0 until measured. */
  n: number
  words: number
  inline: Inline
  /** Offsets at which typeset lines 2, 3, … start. Measured on demand. */
  breaks?: number[]
  /** Extra word spacing for each typeset line of justified text, in pixels. */
  spacing?: number[]
}

export type Kind = 'p' | 'h' | 'code' | 'fence' | 'hr' | 'dim' | 'empty' | 'sep' | 'tail' | 'box'

export interface Unit extends Flow {
  from: number
  to: number
  kind: Kind
  cls: string
  indent: number
  quote: number
  /** First-line indent in pixels. */
  first: number
  justify: boolean
  prefix: Prefix
  text: string
  info?: Info
  group?: { from: number; to: number }
  box?: Box
}

const NO_PREFIX: Prefix = { length: 0, bullet: '', task: -1 }
const NO_INLINE: Inline = { marks: [], hides: [] }

let cache = new Map<string, Info>()
export const clearInfo = () => { cache = new Map() }

export interface OpenBox { from: number; to: number; h: number; box: Box; breakAfter?: boolean }

export function readUnits(doc: Text, tree: Tree, m: Metrics, open: OpenBox | null, front: { from: number; to: number } | null): Unit[] {
  const { lines, boxes } = readStructure(tree, doc)
  const slice = (a: number, b: number) => doc.sliceString(a, b)
  if (front) boxes.unshift({ ...front, type: 'front matter' })
  if (open) boxes.push({ from: open.from, to: open.to, type: open.box.type })
  boxes.sort((a, b) => a.from - b.from)

  const units: Unit[] = []
  let pos = 0, number = 0, box = 0, blanks = 0, skip = -1
  for (const text of doc.iterLines()) {
    number++
    const from = pos, to = pos + text.length
    pos = to + 1
    if (from <= skip) continue
    while (box < boxes.length && boxes[box].from < from) box++
    const b = boxes[box]
    if (b && b.from === from) {
      skip = b.to
      blanks = 0
      if (open && b.from === open.from) units.push({ ...boxUnit(open.from, open.to, open.box, open.h), breakAfter: open.breakAfter })
      else {
        const r = renderBox(b, doc, m)
        const u = boxUnit(b.from, b.to, { type: b.type, html: r.html }, r.h)
        u.breakAfter = b.type === 'page break'
        units.push(u)
      }
      continue
    }
    const c = lines[number]
    if (!c || (!text.trim() && c.kind === 'p')) {
      // Blank lines alternate between the space that separates two paragraphs and an empty paragraph.
      const lead = units.length === 0 || (units[units.length - 1].kind === 'empty' && blanks === 0)
      const last = to === doc.length
      const kind: Kind = lead ? 'empty' : blanks % 2 ? 'empty' : last ? 'tail' : 'sep'
      if (!lead) blanks++
      units.push(blank(from, to, kind, m))
      continue
    }
    blanks = 0
    let first = 0
    if (m.firstLine && isPlain(c) && !(c.para && from > c.para.from)) {
      // The first paragraph after a heading, list, table or empty line starts flush left.
      const sep = units.at(-1), before = units.at(-2)
      if (sep?.kind === 'sep' && before?.kind === 'p' && !before.indent) {
        first = m.firstLine
        sep.h = 0
        sep.cls += ' u-close'
      }
    }
    units.push(lineUnit(from, to, text, c, tree, slice, m, first))
  }
  return units
}

const isPlain = (c: LineCtx) => c.kind === 'p' && !c.quote && !c.list

function boxUnit(from: number, to: number, box: Box, h: number): Unit {
  return { type: 'block', kind: 'box', from, to, box, h, n: 0, lh: 0, padTop: 0, cls: '', indent: 0, quote: 0, first: 0, justify: false, prefix: NO_PREFIX, text: '' }
}

function blank(from: number, to: number, kind: Kind, m: Metrics): Unit {
  const empty = kind === 'empty'
  return {
    type: empty ? 'lines' : 'sep', kind, from, to, n: 1, lh: m.line, padTop: 0, h: kind === 'sep' ? m.sep : 0,
    cls: `u u-${kind}`, indent: 0, quote: 0, first: 0, justify: false, prefix: NO_PREFIX, text: '',
  }
}

function lineUnit(from: number, to: number, text: string, c: LineCtx, tree: Tree, slice: (a: number, b: number) => string, m: Metrics, first: number): Unit {
  const prefix = readPrefix(text, c)
  const indent = c.quote * m.quoteIndent + c.list * m.listIndent
  const name = c.kind === 'h' ? `h${c.level}` : c.kind
  const context = c.para ? '\u0000' + slice(c.para.from, c.para.to) + '\u0000' + (from - c.para.from) : ''
  const key = `${name}|${indent}|${first}|${prefix.length}|${text}${context}`
  let info = cache.get(key)
  if (!info) {
    const plain = c.kind === 'code' || c.kind === 'fence' || c.kind === 'dim' || c.kind === 'hr'
    const inline = plain ? NO_INLINE : readInline(tree, slice, from + prefix.length, to, from)
    info = { n: 0, inline, words: plain ? 0 : countWords(text.slice(prefix.length)) }
    if (cache.size > 40000) cache.clear()
    cache.set(key, info)
  }
  const head = c.kind === 'h' ? m.heads[c.level - 1] : null
  return {
    type: 'lines', kind: c.kind, from, to, text, info, prefix, indent, quote: c.quote, first, justify: m.justify && c.kind === 'p', group: c.group,
    n: info.n, h: 0,
    lh: head ? head.line : c.kind === 'fence' ? Math.round(m.line / 2) : m.line,
    padTop: head ? head.padTop : 0,
    keepNext: !!head,
    cls: `u u-${name}` + (c.quote ? ' u-quote' : ''),
  }
}
