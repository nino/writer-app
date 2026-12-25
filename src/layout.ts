/** Keeps the page layout in step with the document, and draws its vertical
 * structure: line styles, rendered boxes and the gaps between sheets.
 *
 * The cost of an edit depends on the size of the edit, not of the document:
 * only the blocks that changed are read and measured again. When a lot changes
 * at once, the text near the reader is measured immediately and the rest
 * is estimated, until `settle.ts` has measured it in the background. */
import { Annotation, StateField, StateEffect, EditorSelection, EditorState, type ChangeDesc, type Range, type Transaction } from '@codemirror/state'
import { Decoration, EditorView, WidgetType, type DecorationSet } from '@codemirror/view'
import { TreeFragment } from '@lezer/common'
import { computeMetrics, DEFAULTS, type Metrics } from './settings'
import { parser, frontMatter, topBlocks, DocInput, type Block, type Span } from './markdown'
import { paginate, type PageBreak, type Part } from './paginate'
import { readUnits, clearInfo, isNote, type Box, type Unit, type OpenBox } from './units'
import { numberNotes, noteLines, sizeNote, noteHTML, footHTML } from './footnotes'
import { boxKey, clearBoxes, renderBoxes, renderedBox } from './boxes'
import { measureLines, measureBreaks, measureEdited, lineBreaks, guessBreak } from './measure'
import { unitStyle } from './render'
import { EmbedWidget, type Sheet } from './embedded'
import { isNote as isText, readWiki, withoutMd, baseName } from './wiki'
import { linked } from './vault'

let metrics: Metrics = computeMetrics(DEFAULTS)
export const getMetrics = () => metrics
export function setMetrics(m: Metrics) {
  const old = metrics
  metrics = m
  // Page height and vertical margins have no influence on where lines break.
  const sameLines = JSON.stringify({ ...old, pageH: 0, mmH: 0, marginY: 0, contentH: 0 }) === JSON.stringify({ ...m, pageH: 0, mmH: 0, marginY: 0, contentH: 0 })
  if (!sameLines) clearInfo()
  clearBoxes(sameLines ? Math.min(old.contentH, m.contentH) : 0)
}

/** The page setup changed. */
export const relayout = StateEffect.define<null>()
/** More text has been measured. */
export const measured = StateEffect.define<null>()
/** These boxes have to be rendered again. */
export const staleBoxes = StateEffect.define<Set<string>>()

/** Links may lead to other files now, or embedded notes have been read. */
export const vaultChanged = StateEffect.define<null>()

/** The box whose source is being edited. Its slot on the page keeps its height until it closes. */
export const setOpenBox = StateEffect.define<OpenBox | null>()
export const openBox = StateField.define<OpenBox | null>({
  create: () => null,
  update(v, tr) {
    if (v && tr.docChanged) v = { ...v, from: tr.changes.mapPos(v.from, -1), to: tr.changes.mapPos(v.to, 1) }
    for (const e of tr.effects) if (e.is(setOpenBox)) v = e.value
    return v
  },
})

/** Front matter is masked whether its box is open or not, so `shown` tells the two apart. */
interface Masked extends Span { shown?: boolean }

export interface Layout {
  blocks: readonly Block[]
  fragments: readonly TreeFragment[]
  /** Ranges that the parser does not see. */
  masked: readonly Masked[]
  units: readonly Unit[]
  /** Where each unit starts, and after the last one, the document's length + 1. */
  starts: Int32Array
  breaks: readonly PageBreak[]
  /** Document positions of the breaks. */
  breakPos: readonly number[]
  endY: number
  /** The footnotes on the last page. */
  endFoot?: readonly Part[]
  /** The footnotes in order of their numbers: which unit has the text, and which the first reference. */
  notes: readonly { i: number; ref: number; box: Box }[]
  /** Which footnotes belong to which line, as text. */
  noteKey: string
  words: number
  /** How many units have an estimated height. */
  pending: number
  /** How many breaks or footnotes are in a paragraph at an estimated position. */
  loose: number
  /** Line styles and boxes. */
  lines: DecorationSet
  /** Gaps between sheets. */
  gaps: DecorationSet
  /** Embedded notes, with the gaps between sheets that are inside them. */
  embeds: DecorationSet
}

/** A unit together with its place in the document. */
export interface Placed { u: Unit; i: number; from: number; to: number }
export const place = (l: Layout, i: number): Placed => ({ u: l.units[i], i, from: l.starts[i], to: l.starts[i] + Math.max(0, l.units[i].len) })

/** The unit at a position. Of an embedded note and the line with its link, it is the line. */
function indexAt(starts: Int32Array, pos: number): number {
  let lo = 0, hi = starts.length - 2
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (starts[mid] <= pos) lo = mid
    else hi = mid - 1
  }
  return lo
}
/** The same, but the first line of the embedded note. */
const firstAt = (units: readonly Unit[], starts: Int32Array, pos: number) => { const i = indexAt(starts, pos); return i - (units[i].embeds ?? 0) }
export const unitIndexAt = (l: Layout, pos: number) => indexAt(l.starts, pos)
export const unitAt = (state: EditorState, pos: number): Placed => {
  const l = state.field(layoutField)
  return place(l, unitIndexAt(l, pos))
}

/** The part of the document on screen, which is measured first. */
let seen: Span = { from: 0, to: 0 }, seenInside = 0
/** `inside` is how many lines of an embedded note are above it. */
export const setSeen = (s: Span, inside = 0) => { seen = s; seenInside = inside }

/** How much is measured at once before the rest is left to the background. */
const AT_ONCE = 130
export const cost = (u: Unit) => u.box ? 8 + u.text.length / 300 : 1 + u.text.length / 400

/** Calls `f` for the indices from `lo` to `hi`, nearest to `mid` first, until it returns false. */
export function outward(lo: number, hi: number, mid: number, f: (i: number) => boolean | void) {
  mid = Math.min(Math.max(mid, lo), hi)
  for (let d = 0; mid + d < hi || mid - d > lo; d++) {
    if (mid + d < hi && f(mid + d) === false) return
    if (mid - d - 1 >= lo && f(mid - d - 1) === false) return
  }
}

export const isMeasured = (u: Unit) => u.box ? !!renderedBox(u) : !u.info || u.info.n > 0
const finished = (u: Unit): Unit => {
  if (!u.box) return { ...u, n: u.info!.n, ready: true }
  const { html, h } = renderedBox(u)!
  if (isNote(u)) return sizeNote({ ...u, box: { ...u.box, html, lines: Math.max(1, Math.round(h / metrics.note.line)) }, ready: true }, metrics)
  return { ...u, box: { ...u.box, html }, h, ready: true }
}

/** Gives the units from `lo` to `hi` their real sizes, as far as that is quick. Returns the changed ones. */
function fill(units: Unit[], lo: number, hi: number, near: number): number[] {
  const done: number[] = [], todo: Unit[] = [], at: number[] = []
  let sum = 0
  outward(lo, hi, near, i => {
    const u = units[i]
    if (u.ready) return
    if (isMeasured(u)) { units[i] = finished(u); done.push(i) }
    else if (sum < AT_ONCE) { sum += cost(u); todo.push(u); at.push(i) }
  })
  if (todo.length) {
    measureLines(todo)
    renderBoxes(todo.filter(u => u.box), metrics)
    for (const i of at) { units[i] = finished(units[i]); done.push(i) }
  }
  return done
}

const sameFlow = (a: Unit, b: Unit) =>
  a.type === b.type && a.n === b.n && a.h === b.h && a.lh === b.lh && a.padTop === b.padTop && a.keepNext === b.keepNext && a.breakAfter === b.breakAfter

/** What changed between two states of the document, as one range. */
interface Edit { fromA: number; toA: number; fromB: number; toB: number }

function editOf(changes: ChangeDesc, before: readonly Masked[], after: readonly Masked[]): Edit | null {
  let fromA = Infinity, toA = -1, fromB = Infinity, toB = -1
  const add = (a: number, b: number, c: number, d: number) => {
    fromA = Math.min(fromA, a); toA = Math.max(toA, b); fromB = Math.min(fromB, c); toB = Math.max(toB, d)
  }
  changes.iterChangedRanges(add)
  const moved = before.map(s => ({ ...s, from: changes.mapPos(s.from, -1), to: changes.mapPos(s.to, 1) }))
  const has = (all: readonly Masked[], s: Masked) => all.some(o => o.from === s.from && o.to === s.to && o.shown === s.shown)
  moved.forEach((s, i) => { if (!has(after, s)) add(before[i].from, before[i].to, s.from, s.to) })
  const back = after.some(s => !has(moved, s)) ? changes.invertedDesc : null
  for (const s of after) if (!has(moved, s)) add(back!.mapPos(s.from, -1), back!.mapPos(s.to, 1), s.from, s.to)
  return toA < 0 ? null : { fromA, toA, fromB, toB }
}

function build(state: EditorState, old: Layout | null, tr: Transaction | null): Layout {
  const { doc } = state
  const open = state.field(openBox)
  const front = frontMatter(doc)
  const shown = front && !(open && open.from === 0) ? front : null
  const masked: Masked[] = []
  if (shown) masked.push({ ...shown, shown: true })
  if (open) masked.push({ from: open.from, to: open.to })
  const restyled = !old || tr!.effects.some(e => e.is(relayout) || e.is(vaultChanged))

  // Parse, handing the parser everything it can use again.
  const edit = old && tr ? editOf(tr.changes, old.masked, masked) : null
  let blocks = old?.blocks ?? [], fragments = old?.fragments ?? []
  if (!old || edit) {
    // Indented text joins the footnote before it, however many blank lines are in between. So that one is always parsed again.
    const prev = edit && blocks.findLast(b => b.from < edit.fromA), end = prev?.tree.type.name === 'FootnoteDefinition' ? prev.from + prev.tree.length : Infinity
    const unread = edit && end < edit.fromA ? { ...edit, fromA: end, fromB: edit.fromB - (edit.fromA - end) } : edit
    const tree = parser.parse(new DocInput(doc, masked), unread ? TreeFragment.applyChanges(fragments, [unread]) : [])
    blocks = topBlocks(tree)
    fragments = TreeFragment.addTree(tree)
  }

  // Read the lines around the change into units, and keep the others.
  let units: Unit[], starts: Int32Array, words: number
  let lo = 0, hi: number, oldHi = 0, shift = 0
  const count = (us: readonly Unit[], a: number, b: number) => { let n = 0; for (let i = a; i < b; i++) n += us[i].info?.words ?? us[i].words ?? 0; return n }
  if (restyled || !old) {
    units = readUnits(doc, blocks, 0, doc.length, [], { open, front: shown }, metrics)
    hi = units.length
    starts = positions(units, 0, units.length, 0, new Int32Array(units.length + 1))
    words = count(units, 0, hi)
  } else if (edit) {
    shift = doc.length - tr!.startState.doc.length
    const was = old.blocks
    let a = 0, b = 0
    const most = Math.min(was.length, blocks.length)
    while (a < most && was[a].tree === blocks[a].tree && was[a].from === blocks[a].from && blocks[a].from < edit.fromB) a++
    // The change may touch the end of the last of these.
    while (a > 0 && lastLine(state, blocks[a - 1]) >= edit.fromB) a--
    while (b < most - a) {
      const x = was[was.length - 1 - b], y = blocks[blocks.length - 1 - b]
      if (x.tree !== y.tree || x.from + shift !== y.from || y.from <= edit.toB) break
      b++
    }
    // One block past the change is read as well, because its indent depends on what is before it.
    if (b) b--
    // And past footnotes, which count as if they were not there.
    const hidden = (x: Block, y: Block) => x.tree.type.name === 'FootnoteDefinition' || (open?.box.type === 'footnote' && open.from > x.from && open.from < y.from)
    while (b && hidden(blocks[blocks.length - 1 - b], blocks[blocks.length - b])) b--
    const from = a ? lastLine(state, blocks[a - 1]) + 1 : 0
    const to = b ? lastLine(state, blocks[blocks.length - 1 - b]) : doc.length
    if (from > doc.length) return build(state, null, null) // cannot happen: a change lies after `from`
    lo = from ? firstAt(old.units, old.starts, from) : 0
    oldHi = to < doc.length ? firstAt(old.units, old.starts, to + 1 - shift) : old.units.length
    const fresh = readUnits(doc, blocks.slice(a, blocks.length - b), from, to, old.units.slice(Math.max(0, lo - 40), lo), { open, front: shown }, metrics)
    units = old.units.slice(0, lo).concat(fresh, old.units.slice(oldHi))
    hi = lo + fresh.length
    starts = new Int32Array(units.length + 1)
    starts.set(old.starts.subarray(0, lo))
    positions(units, lo, hi, from, starts)
    for (let i = hi, j = oldHi; i < starts.length; i++, j++) starts[i] = old.starts[j] + shift
    words = old.words - count(old.units, lo, oldHi) + count(units, lo, hi)
  } else {
    units = old.units.slice()
    ;({ starts, words } = old)
    hi = 0
  }

  // Measure.
  let refill = !!old?.pending && !!tr?.effects.some(e => e.is(measured))
  for (const e of tr?.effects ?? []) if (e.is(staleBoxes)) {
    refill = true
    units.forEach((u, i) => { if (u.box && (!open || u.virtual || starts[i] !== open.from) && e.value.has(boxKey(u))) units[i] = { ...u, ready: false } })
  }
  const { at, first, changed } = numberNotes(units, metrics)
  const nearest = edit ? indexAt(starts, edit.toB) : firstAt(units, starts, Math.min(seen.from, doc.length)) + seenInside
  if (edit && !restyled) {
    // The first and the last changed paragraph are likely to be edited versions of what was there.
    for (const [i, j] of [[lo, lo], [hi - 1, oldHi - 1]]) if (i >= lo && j >= lo && j < oldHi) measureEdited(units[i], old!.units[j])
    if (hi - lo === oldHi - lo) for (let i = lo; i < hi; i++) measureEdited(units[i], old!.units[i])
  }
  let filled = fill(units, lo, hi, nearest)
  if (changed.length) filled = filled.concat(changed, fill(units, Math.min(...changed), Math.max(...changed) + 1, nearest))
  if (refill) filled = filled.concat(fill(units, 0, units.length, nearest))
  let pending = 0
  for (const u of units) if (!u.ready) pending++

  // Break into pages, unless the change had no effect on any height.
  let breaks: readonly PageBreak[], endY: number, endFoot: readonly Part[] | undefined
  const { lines: onLines, loose: unsure } = noteLines(units, { at, first, changed }, nearest)
  const noteKey = JSON.stringify([...onLines])
  const notes = at.map(i => ({ i, ref: 0, box: units[i].box! }))
  for (const f of first) for (const n of f.notes) notes[n.id - 1].ref = f.i
  const sameNotes = !!old && notes.length === old.notes.length && notes.every((n, i) => n.box.html === old.notes[i].box.html)
  let steady = !!old && !restyled && !refill && hi - lo === oldHi - lo
  for (let i = lo; steady && i < hi; i++) steady = sameFlow(units[i], old!.units[i])
  for (const i of changed) steady &&= sameFlow(units[i], old!.units[i])
  steady &&= noteKey === old!.noteKey
  if (steady) ({ breaks, endY, endFoot } = old!)
  else ({ breaks, endY, endFoot } = paginate(units, metrics.contentH, notes.length ? { at: onLines, lh: metrics.note.line, sep: metrics.note.sep } : undefined))

  // Find the places of the breaks in the text.
  const split: Unit[] = []
  let sum = 0
  const nearBreak = breaks.findIndex(b => b.index >= nearest)
  outward(0, breaks.length, nearBreak < 0 ? breaks.length : nearBreak, i => {
    const b = breaks[i], u = units[b.index]
    if (!b.line || !u.ready || u.info!.breaks) return
    split.push(u)
    return (sum += 3 + u.text.length / 150) < AT_ONCE / 3
  })
  measureBreaks(split)
  let loose = unsure
  const breakPos = breaks.map(b => {
    const u = units[b.index], from = starts[b.index]
    if (u?.virtual) {
      if (b.line && !(u.ready && u.info!.breaks)) loose++
      // The cursor can only be at the start of an embedded note, so all pages after the first come later.
      return isInside(units, starts, b) ? starts[indexAt(starts, from) + 1] : from
    }
    if (!b.line) return from
    if (u.ready && u.info!.breaks) return from + (lineBreaks(u)[b.line - 1] ?? 0)
    loose++
    return from + guessBreak(u, b.line)
  })

  // Draw.
  let lines: DecorationSet
  if (restyled || !old || filled.length > 500) lines = Decoration.set(units.flatMap((u, i) => draw(u, starts[i])))
  else {
    lines = old.lines
    if (tr!.docChanged) lines = lines.map(tr!.changes)
    if (hi > lo) lines = lines.update({ filterFrom: starts[lo], filterTo: starts[hi] - 1, filter: () => false, add: units.slice(lo, hi).flatMap((u, i) => draw(u, starts[lo + i])) })
    for (const i of filled) if (units[i].box && !units[i].virtual && (i < lo || i >= hi)) lines = lines.update({ filterFrom: starts[i], filterTo: starts[i], filter: () => false, add: draw(units[i], starts[i]) })
  }
  let gaps: DecorationSet, embeds: DecorationSet
  // A page with nothing but the rest of a footnote starts past the end.
  if (steady && sameNotes && breaks.at(-1)?.index !== units.length && breaks.every((_, i) => Math.min(breakPos[i], doc.length) === tr!.changes.mapPos(Math.min(old!.breakPos[i], tr!.startState.doc.length), -1))) gaps = old!.gaps.map(tr!.changes)
  else gaps = drawGaps(units, starts, breaks, breakPos, endY, endFoot, notes.map(n => n.box), doc.length)
  const boxes = notes.map(n => n.box)
  if (steady && sameNotes && !changed.length && !units.slice(lo, hi).some(u => u.embeds) && !old!.units.slice(lo, oldHi).some(u => u.embeds)) embeds = old!.embeds.map(tr!.changes)
  else embeds = drawEmbeds(units, starts, breaks, boxes)

  return { blocks, fragments, masked, units, starts, breaks, breakPos, endY, endFoot, notes, noteKey, words, pending, loose, lines, gaps, embeds }
}

function positions(units: readonly Unit[], lo: number, hi: number, at: number, into: Int32Array) {
  for (let i = lo; i < hi; i++) { into[i] = at; at += units[i].len + 1 }
  into[hi] = at
  return into
}

/** The end of the last line of a block. */
function lastLine({ doc }: EditorState, b: Block): number {
  const to = Math.min(b.from + b.tree.length, doc.length)
  // Some blocks end on the newline after them.
  return doc.lineAt(to > b.from && doc.sliceString(to - 1, to) === '\n' ? to - 1 : to).to
}

export const layoutField = StateField.define<Layout>({
  create: state => build(state, null, null),
  update(v, tr) {
    const moved = tr.startState.field(openBox) !== tr.state.field(openBox)
    if (!tr.docChanged && !moved && !tr.effects.some(e => e.is(relayout) || e.is(vaultChanged) || e.is(measured) || e.is(staleBoxes))) return v
    return build(tr.state, v, tr)
  },
  provide: f => [EditorView.decorations.from(f, v => v.lines), EditorView.decorations.from(f, v => v.gaps), EditorView.decorations.from(f, v => v.embeds)],
})

export function pageOf(l: Layout, pos: number): number {
  let n = 1
  for (const p of l.breakPos) if (p <= pos) n++
  return n
}

// ---- drawing

class Gap extends WidgetType {
  constructor(readonly height: number, readonly page: number, readonly indent: number, readonly block: boolean, readonly notes: string, readonly m = metrics) { super() }
  eq(o: Gap) { return o.notes === this.notes && o.height === this.height && o.page === this.page && o.indent === this.indent && o.block === this.block && o.m === this.m }
  get estimatedHeight() { return this.height }
  toDOM() {
    const el = document.createElement(this.block ? 'div' : 'span')
    el.className = 'gap'
    el.style.cssText = `height:${this.height}px;margin-left:${-this.m.marginX - this.indent}px`
    el.setAttribute('aria-hidden', 'true')
    el.innerHTML = `${this.notes}<span class="gap-foot">${this.page}</span><span class="gap-desk"></span>`
    return el
  }
  ignoreEvent() { return false }
}

class Filler extends WidgetType {
  constructor(readonly height: number, readonly page: number, readonly notes: string) { super() }
  eq(o: Filler) { return o.notes === this.notes && o.height === this.height && o.page === this.page }
  get estimatedHeight() { return this.height }
  toDOM() {
    const el = document.createElement('div')
    el.className = 'filler'
    el.style.height = `${this.height}px`
    el.setAttribute('aria-hidden', 'true')
    el.innerHTML = `${this.notes}<span class="gap-foot">${this.page}</span>`
    return el
  }
  ignoreEvent() { return false }
}

class BoxWidget extends WidgetType {
  constructor(readonly type: string, readonly html: string, readonly h: number) { super() }
  eq(o: BoxWidget) { return o.type === this.type && o.html === this.html && o.h === this.h }
  get estimatedHeight() { return this.h }
  toDOM() {
    const el = document.createElement('div')
    el.className = 'box' + (this.h ? '' : ' box-ghost')
    el.style.height = `${this.h}px`
    if (this.h) el.innerHTML = `<div class="box-content">${this.html}</div>`
    if (this.type === 'footnote') el.className = this.h ? 'box box-ghost box-note' : 'box-hidden'
    if (!this.h || this.type === 'footnote') {
      const tag = document.createElement('span')
      tag.className = 'ghost-tag'
      tag.textContent = this.type === 'footnote' ? 'unused footnote' : this.type
      el.append(tag)
    }
    return el
  }
  ignoreEvent() { return false }
}

/** What a box shows in its place in the text. */
export const boxHTML = (u: Unit) => !isNote(u) ? u.box!.html : u.number ? '' : `<div class="note" style="padding-top:${metrics.sep}px">${noteHTML(u.box!.html, '')}</div>`

const lineStyles = new Map<string, Decoration>()
function draw(u: Unit, from: number): Range<Decoration>[] {
  if (u.virtual || u.embeds) return [] // see `drawEmbeds`
  if (u.box) {
    const widget = new BoxWidget(u.box.type, boxHTML(u), u.h)
    return [u.len
      ? Decoration.replace({ widget, block: true }).range(from, from + u.len)
      : Decoration.widget({ widget, block: true, side: -1 }).range(from)]
  }
  const style = unitStyle(u), key = `${u.cls}|${style}`
  let d = lineStyles.get(key)
  if (!d) lineStyles.set(key, d = Decoration.line({ class: u.cls, attributes: style ? { style } : undefined }))
  return [d.range(from)]
}

// ---- embedded notes

/** Whether a break falls between two lines of an embedded note, rather than in front of it. */
const isInside = (units: readonly Unit[], starts: Int32Array, b: PageBreak) =>
  !!units[b.index]?.virtual && (b.line > 0 || b.index > firstAt(units, starts, starts[b.index]))

function drawEmbeds(units: readonly Unit[], starts: Int32Array, breaks: readonly PageBreak[], notes: readonly Box[]): DecorationSet {
  const out: Range<Decoration>[] = []
  let next = 0
  units.forEach((u, i) => {
    if (!u.embeds || u.virtual) return
    const first = i - u.embeds, sheets: Sheet[] = []
    while (next < breaks.length && breaks[next].index < first) next++
    let from = { index: 0, line: 0 }, top = first === 0
    if (breaks[next]?.index === first && !breaks[next].line) { top = true; next++ }
    const add = (to: Sheet['to'], gap: Sheet['gap']) => {
      let h = 0
      for (let k = from.index; k <= to.index && k < u.embeds!; k++) {
        const v = units[first + k], a = k === from.index ? from.line : 0, b = k === to.index ? to.line : v.n
        if (k === to.index && !b) break
        h += v.type === 'lines' ? (a || (top && k === from.index) ? 0 : v.padTop) + (b - a) * v.lh : v.h
      }
      sheets.push({ from, to, top, h, gap })
      from = to
      top = true
    }
    for (; next < breaks.length && breaks[next].index < i; next++) {
      const b = breaks[next]
      add({ index: b.index - first, line: b.line }, { h: gapHeight(b), page: next + 1, foot: footHTML(b.foot, notes, metrics) })
    }
    add({ index: u.embeds, line: 0 }, null)
    const link = readWiki(u.box!.link!.trim())!, file = linked(link)
    const name = file && isText(file) ? withoutMd(baseName(file)) + (link.sub && ` › ${link.sub}`) : link.target
    out.push(Decoration.replace({ widget: new EmbedWidget(name, units.slice(first, i), sheets, metrics), block: true }).range(starts[i], starts[i] + u.len))
  })
  return Decoration.set(out)
}

/** How far below the start of its embedded note a line is, for all lines and the end of the note. */
export function depths(l: Layout, embed: number): number[] {
  const first = embed - (l.units[embed].embeds ?? 0), sum = heights(l), out: number[] = []
  // The gaps inside a paragraph are part of its own height.
  const between = l.breaks.filter(b => !b.line && b.index > first && b.index <= embed)
  let gaps = 0, next = 0
  for (let i = first; i <= embed; i++) {
    if (between[next]?.index === i) gaps += gapHeight(between[next++])
    out.push(sum[i] - sum[first] + gaps)
  }
  return out
}

const gapHeight = (b: PageBreak) => metrics.contentH - b.y + 2 * metrics.marginY + metrics.desk

const sums = new WeakMap<Layout, Float64Array>()
/** How much height the text before each unit takes, without the gaps that stand between two units. */
export function heights(l: Layout): Float64Array {
  let sum = sums.get(l)
  if (sum) return sum
  sums.set(l, sum = new Float64Array(l.units.length + 1))
  const own = new Float64Array(l.units.length)
  l.units.forEach((u, i) => { own[i] = u.type === 'lines' ? (i ? u.padTop : 0) + u.n * u.lh : u.h })
  for (const b of l.breaks) {
    const u = l.units[b.index]
    if (b.line) own[b.index] += gapHeight(b)
    else if (u?.type === 'lines') own[b.index] -= u.padTop
  }
  for (let i = 0; i < own.length; i++) sum[i + 1] = sum[i] + own[i]
  return sum
}

const topLine = Decoration.line({ class: 'u-top' })
function drawGaps(units: readonly Unit[], starts: Int32Array, breaks: readonly PageBreak[], breakPos: readonly number[], endY: number, endFoot: readonly Part[] | undefined, notes: readonly Box[], length: number): DecorationSet {
  const out: Range<Decoration>[] = []
  if (units.length && !units[0].box && !units[0].virtual) out.push(topLine.range(0))
  breaks.forEach((b, i) => {
    const u = units[b.index], block = !b.line
    if (isInside(units, starts, b)) return
    const height = gapHeight(b)
    out.push(Decoration.widget({ widget: new Gap(height, i + 1, block ? 0 : u.indent, block, footHTML(b.foot, notes, metrics)), block, side: !u ? 9 : block ? -2 : -1 }).range(Math.min(breakPos[i], length)))
    if (block && u && !u.box && !u.virtual) out.push(topLine.range(breakPos[i]))
  })
  out.push(Decoration.widget({ widget: new Filler(Math.max(0, metrics.contentH - endY), breaks.length + 1, footHTML(endFoot, notes, metrics)), block: true, side: 10 }).range(length))
  return Decoration.set(out, true)
}

/** The blank line between two paragraphs is drawn as spacing, so the cursor
 * never rests there and deleting across it removes both newlines. */
export function skipSeparator(state: EditorState, pos: number, forward: boolean): number {
  const l = state.field(layoutField)
  const { u, i } = place(l, unitIndexAt(l, pos))
  const blank = u.kind === 'sep' || u.kind === 'tail'
  if (!blank && !u.number) return pos
  const to = !blank ? pos : forward && u.kind === 'sep' && l.units[i + 1] ? l.starts[i + 1] : i > 0 ? l.starts[i] - 1 : pos
  if (!l.units[unitIndexAt(l, to)].number) return to
  // Footnotes are edited at the foot of the page, so the cursor passes over their place in the text.
  const look = (d: 1 | -1) => {
    let j = i
    while (l.units[j] && (l.units[j].number || l.units[j].kind === 'sep' || l.units[j].kind === 'tail')) j += d
    return l.units[j] && (d > 0 ? l.starts[j] : l.starts[j] + l.units[j].len)
  }
  return (forward ? look(1) ?? look(-1) : look(-1) ?? look(1)) ?? to
}

/** Marks a selection that is meant to be inside a footnote. */
export const intoNote = Annotation.define<boolean>()

export const separators = [
  EditorState.transactionFilter.of(tr => {
    if (!tr.selection || tr.docChanged || tr.newSelection.ranges.length > 1 || !tr.newSelection.main.empty) return tr
    if (tr.effects.some(e => e.is(setOpenBox)) || tr.annotation(intoNote) || tr.startState.field(openBox)) return tr
    const { head } = tr.newSelection.main
    const old = tr.startState.selection.main.head
    const to = skipSeparator(tr.startState, head, old < head)
    return to === head ? tr : [tr, { selection: EditorSelection.cursor(to), sequential: true }]
  }),
  EditorView.atomicRanges.of(view => {
    const out: Range<Decoration>[] = []
    const l = view.state.field(layoutField)
    for (let i = unitIndexAt(l, view.viewport.from); i < l.units.length && l.starts[i] <= view.viewport.to; i++) {
      const { u, from, to } = place(l, i)
      if (u.kind === 'sep' && !u.virtual && i > 0 && to < view.state.doc.length) out.push(Decoration.mark({}).range(from - 1, to + 1))
    }
    return Decoration.set(out)
  }),
]
