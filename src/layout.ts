/** Keeps the page layout in step with the document, and draws its vertical
 * structure: line styles, rendered boxes and the gaps between sheets. */
import { StateField, StateEffect, EditorSelection, EditorState, type Range, type Transaction } from '@codemirror/state'
import { Decoration, EditorView, WidgetType, type DecorationSet } from '@codemirror/view'
import { TreeFragment, type Tree } from '@lezer/common'
import { computeMetrics, DEFAULTS, type Metrics } from './settings'
import { parser, frontMatter } from './markdown'
import { paginate, type PageBreak } from './paginate'
import { readUnits, clearInfo, type Unit, type OpenBox } from './units'
import { clearBoxes } from './boxes'
import { measureLines, lineBreaks } from './measure'
import { unitStyle } from './render'

let metrics: Metrics = computeMetrics(DEFAULTS)
export const getMetrics = () => metrics
export function setMetrics(m: Metrics) {
  metrics = m
  clearInfo()
  clearBoxes()
}

export const relayout = StateEffect.define<null>()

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

type Span = { from: number; to: number }

export interface Layout {
  tree: Tree
  fragments: readonly TreeFragment[]
  masked: Span[]
  units: Unit[]
  breaks: PageBreak[]
  /** Document positions of the breaks. */
  breakPos: number[]
  endY: number
  words: number
  deco: DecorationSet
}

/** Blanks out ranges that the markdown parser should not see, keeping every position. */
function mask(text: string, spans: Span[]): string {
  for (const s of spans) text = text.slice(0, s.from) + text.slice(s.from, s.to).replace(/[^\n]/g, ' ') + text.slice(s.to)
  return text
}

function build(state: EditorState, old: Layout | null, tr: Transaction | null): Layout {
  const text = state.doc.toString()
  const open = state.field(openBox)
  const front = frontMatter(text)
  const masked: Span[] = []
  if (front && !(open && open.from === 0)) masked.push(front)
  if (open) masked.push(open)

  let fragments: readonly TreeFragment[] = []
  if (old && tr) {
    const same = old.masked.length === masked.length && old.masked.every((s, i) =>
      tr.changes.mapPos(s.from, -1) === masked[i].from && tr.changes.mapPos(s.to, 1) === masked[i].to)
    if (same) {
      const changed: { fromA: number; toA: number; fromB: number; toB: number }[] = []
      tr.changes.iterChangedRanges((fromA, toA, fromB, toB) => changed.push({ fromA, toA, fromB, toB }))
      fragments = changed.length ? TreeFragment.applyChanges(old.fragments, changed) : old.fragments
    }
  }
  const tree = parser.parse(mask(text, masked), fragments)

  const units = readUnits(state.doc, tree, metrics, open, front && masked[0] === front ? front : null)
  measureLines(units)
  const { breaks, endY } = paginate(units, metrics.contentH)
  const breakPos = breaks.map(b => units[b.index].from + (b.line ? lineBreaks(units[b.index])[b.line - 1] ?? 0 : 0))
  let words = 0
  for (const u of units) words += u.info?.words ?? 0
  return {
    tree, fragments: TreeFragment.addTree(tree), masked, units, breaks, breakPos, endY, words,
    deco: decorate(units, breaks, breakPos, endY, state.doc.length),
  }
}

export const layoutField = StateField.define<Layout>({
  create: state => build(state, null, null),
  update(v, tr) {
    const moved = tr.startState.field(openBox) !== tr.state.field(openBox)
    if (!tr.docChanged && !moved && !tr.effects.some(e => e.is(relayout))) return v
    return build(tr.state, v, tr)
  },
  provide: f => EditorView.decorations.from(f, v => v.deco),
})

export function unitIndexAt(units: Unit[], pos: number): number {
  let lo = 0, hi = units.length - 1
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (units[mid].from <= pos) lo = mid
    else hi = mid - 1
  }
  return lo
}
export const unitAt = (state: EditorState, pos: number): Unit | undefined => {
  const { units } = state.field(layoutField)
  return units[unitIndexAt(units, pos)]
}

export function pageOf(l: Layout, pos: number): number {
  let n = 1
  for (const p of l.breakPos) if (p <= pos) n++
  return n
}
/** Length of the text in pages, e.g. 3.4. */
export const pagesWritten = (l: Layout) => l.breaks.length + Math.min(1, l.endY / metrics.contentH)

// ---- drawing

class Gap extends WidgetType {
  constructor(readonly height: number, readonly page: number, readonly indent: number, readonly block: boolean, readonly m = metrics) { super() }
  eq(o: Gap) { return o.height === this.height && o.page === this.page && o.indent === this.indent && o.block === this.block && o.m === this.m }
  get estimatedHeight() { return this.height }
  toDOM() {
    const el = document.createElement(this.block ? 'div' : 'span')
    el.className = 'gap'
    el.style.cssText = `height:${this.height}px;margin-left:${-this.m.marginX - this.indent}px`
    el.setAttribute('aria-hidden', 'true')
    el.innerHTML = `<span class="gap-foot">${this.page}</span><span class="gap-desk"></span>`
    return el
  }
  ignoreEvent() { return false }
}

class Filler extends WidgetType {
  constructor(readonly height: number, readonly page: number) { super() }
  eq(o: Filler) { return o.height === this.height && o.page === this.page }
  get estimatedHeight() { return this.height }
  toDOM() {
    const el = document.createElement('div')
    el.className = 'filler'
    el.style.height = `${this.height}px`
    el.setAttribute('aria-hidden', 'true')
    el.innerHTML = `<span class="gap-foot">${this.page}</span>`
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
    else {
      const tag = document.createElement('span')
      tag.className = 'ghost-tag'
      tag.textContent = this.type
      el.append(tag)
    }
    return el
  }
  ignoreEvent() { return false }
}

function decorate(units: Unit[], breaks: PageBreak[], breakPos: number[], endY: number, length: number): DecorationSet {
  const out: Range<Decoration>[] = []
  const tops = new Set<number>()
  if (units.length) tops.add(0)
  breaks.forEach((b, i) => {
    const u = units[b.index]
    if (!b.line) tops.add(b.index)
    const height = metrics.contentH - b.y + 2 * metrics.marginY + metrics.desk
    const block = !b.line
    out.push(Decoration.widget({ widget: new Gap(height, i + 1, block ? 0 : u.indent, block), block, side: block ? -2 : -1 }).range(breakPos[i]))
  })
  units.forEach((u, i) => {
    if (u.box) {
      const widget = new BoxWidget(u.box.type, u.box.html, u.h)
      out.push(u.from === u.to
        ? Decoration.widget({ widget, block: true, side: -1 }).range(u.from)
        : Decoration.replace({ widget, block: true }).range(u.from, u.to))
      return
    }
    out.push(Decoration.line({ class: u.cls + (tops.has(i) ? ' u-top' : ''), attributes: u.indent || u.first ? { style: unitStyle(u) } : undefined }).range(u.from))
  })
  out.push(Decoration.widget({ widget: new Filler(Math.max(0, metrics.contentH - endY), breaks.length + 1), block: true, side: 10 }).range(length))
  return Decoration.set(out, true)
}

/** The blank line between two paragraphs is drawn as spacing, so the cursor
 * never rests there and deleting across it removes both newlines. */
export function skipSeparator(state: EditorState, pos: number, forward: boolean): number {
  const { units } = state.field(layoutField)
  const i = unitIndexAt(units, pos)
  const u = units[i]
  if (!u || (u.kind !== 'sep' && u.kind !== 'tail')) return pos
  const back = i > 0 ? units[i - 1].to : pos
  return forward && u.kind === 'sep' && units[i + 1] ? units[i + 1].from : back
}

export const separators = [
  EditorState.transactionFilter.of(tr => {
    if (!tr.selection || tr.docChanged || tr.newSelection.ranges.length > 1 || !tr.newSelection.main.empty) return tr
    if (tr.effects.some(e => e.is(setOpenBox))) return tr
    const { head } = tr.newSelection.main
    const old = tr.startState.selection.main.head
    const to = skipSeparator(tr.startState, head, old < head)
    return to === head ? tr : [tr, { selection: EditorSelection.cursor(to), sequential: true }]
  }),
  EditorView.atomicRanges.of(view => {
    const out: Range<Decoration>[] = []
    const { units } = view.state.field(layoutField)
    for (let i = unitIndexAt(units, view.viewport.from); i < units.length && units[i].from <= view.viewport.to; i++) {
      const u = units[i]
      if (u.kind === 'sep' && i > 0 && u.to < view.state.doc.length) out.push(Decoration.mark({}).range(u.from - 1, u.to + 1))
    }
    return Decoration.set(out)
  }),
]
