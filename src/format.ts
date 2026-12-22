/** Bold, italic and strikethrough, as buttons and shortcuts.
 *
 * Marks cannot span lines or overlap halfway in markdown, so a selection is cut
 * into segments that can each be wrapped, and marks already there are merged. */
import { StateEffect, StateField, type ChangeSpec, type EditorState } from '@codemirror/state'
import { EditorView, type Command } from '@codemirror/view'
import { layoutField, openBox, place, unitIndexAt } from './layout'

export type Style = 'bold' | 'italic' | 'strike'
const STYLES: Record<Style, { node: string; cls: string; mark: string }> = {
  bold: { node: 'StrongEmphasis', cls: 't-strong', mark: '**' },
  italic: { node: 'Emphasis', cls: 't-em', mark: '*' },
  strike: { node: 'Strikethrough', cls: 't-del', mark: '~~' },
}

interface Segment { from: number; to: number }
/** An inline element, and the part of it that is text. */
interface Span extends Segment { name: string; start: number; end: number }

/** Styles that apply to the next text typed, chosen without a selection. */
const setPending = StateEffect.define<readonly Style[]>()
const pending = StateField.define<readonly Style[]>({
  create: () => [],
  update(value, tr) {
    for (const e of tr.effects) if (e.is(setPending)) return e.value
    return tr.docChanged || tr.selection ? [] : value
  },
})

/** The parts of the selected lines that can carry a style, without spaces at their ends. */
function* segments(state: EditorState, from: number, to: number): Generator<Segment> {
  const l = state.field(layoutField)
  for (let i = unitIndexAt(l, from); i < l.units.length && l.starts[i] <= to; i++) {
    const { u, from: start, to: end } = place(l, i)
    if (!u.info || (u.kind !== 'p' && u.kind !== 'h')) continue
    const s = trim(state, Math.max(from, start + u.prefix.length), Math.min(to, end))
    if (s) yield s
  }
}

function trim(state: EditorState, from: number, to: number): Segment | null {
  if (from >= to) return null
  const text = state.sliceDoc(from, to)
  const a = text.length - text.trimStart().length, b = text.trimEnd().length
  return a < b ? { from: from + a, to: from + b } : null
}

/** Whether all of the selection, or the text at the cursor, has a style. */
export function hasStyle(state: EditorState, style: Style): boolean {
  if (state.field(openBox)) return false
  const { from, to, empty } = state.selection.main
  const next = state.field(pending).includes(style)
  if (next) return true
  const l = state.field(layoutField), { cls } = STYLES[style]
  const covered = (a: number, b: number) => {
    const { u, from } = place(l, unitIndexAt(l, a))
    // Styles made with HTML tags are not counted, as the buttons leave those alone.
    const marks = (u.info?.inline.marks ?? []).filter(m => m.cls === cls && u.text[m.from] !== '<')
    if (empty) return marks.some(m => from + m.from < a && from + m.to > a)
    // Several phrases in a row count as one if only spaces and control characters separate them.
    let at = a
    for (const m of marks) if (from + m.to > at && (from + m.from <= at || /^[\s*_~]*$/.test(state.sliceDoc(at, from + m.from)))) at = from + m.to
    return at >= b
  }
  if (empty) return covered(from, to)
  let some = false
  for (const s of segments(state, from, to)) {
    if (!covered(s.from, s.to)) return false
    some = true
  }
  return some
}

/** The inline elements that touch a segment, outer ones first. */
function spansAt(state: EditorState, s: Segment): Span[] {
  const { blocks } = state.field(layoutField)
  let a = 0, b = blocks.length - 1
  while (a < b) {
    const mid = (a + b + 1) >> 1
    if (blocks[mid].from <= s.from) a = mid
    else b = mid - 1
  }
  const block = blocks[a], out: Span[] = []
  if (!block) return out
  const base = block.from
  block.tree.iterate({
    from: s.from - base, to: s.to - base,
    enter({ name, node, from, to }) {
      if (!/^(StrongEmphasis|Emphasis|Strikethrough|InlineCode|Link|Image|Autolink|URL|HTMLTag)$/.test(name)) return
      const marks = node.getChildren(name === 'Link' || name === 'Image' ? 'LinkMark' : name === 'Strikethrough' ? 'StrikethroughMark' : 'EmphasisMark')
      const whole = marks.length < 2
      out.push({ name, from: base + from, to: base + to, start: base + (whole ? to : marks[0].to), end: base + (whole ? from : marks[name === 'Link' ? 1 : marks.length - 1].from) })
      // What cannot be wrapped from inside counts as one piece.
      return !whole
    },
  })
  return out
}

/** Whether nothing but control characters lies between two positions. */
const bare = (state: EditorState, a: number, b: number) => a >= b || /^[*_~]*$/.test(state.sliceDoc(a, b))

/** Cuts or widens a segment so that no element other than `node` overlaps it halfway. */
function fit(state: EditorState, s: Segment, node: string): Segment[] {
  let { from, to } = s
  for (let again = true; again;) {
    again = false
    for (const x of spansAt(state, { from, to })) {
      if (x.name === node || x.to <= from || x.from >= to || (from <= x.from && to >= x.to)) continue
      if (from >= x.start && to <= x.end) continue
      // All of its text is selected, or it has none that could be wrapped.
      if (x.start > x.end || (bare(state, x.start, from) && bare(state, to, x.end)) || from < x.start && to > x.end) {
        from = Math.min(from, x.from)
        to = Math.max(to, x.to)
        again = true
        break
      }
      const parts = from < x.start
        ? [trim(state, from, x.from), trim(state, x.start, to)]
        : [trim(state, from, x.end), trim(state, x.to, to)]
      return parts.flatMap(p => p ? fit(state, p, node) : [])
    }
  }
  return [{ from, to }]
}

export const toggle = (style: Style): Command => view => {
  const { state } = view, { node, mark } = STYLES[style]
  if (state.field(openBox)) return false
  let { from, to, empty } = state.selection.main
  const on = hasStyle(state, style)

  if (empty) {
    const next = state.field(pending)
    if (next.includes(style)) {
      view.dispatch({ effects: setPending.of(next.filter(s => s !== style)) })
      return true
    }
    const around = spansAt(state, { from, to }).find(x => x.name === node && x.from < from && x.to > from)
    // At the end of a styled phrase, go on without the style.
    if (on && around && bare(state, from, around.end)) {
      view.dispatch({ selection: { anchor: around.to }, userEvent: 'select' })
      return true
    }
    const word = state.wordAt(from)
    if (word && word.from < from && word.to > from) ({ from, to } = word)
    else if (on && around) { from = around.start; to = around.end }
    else {
      const { u } = place(state.field(layoutField), unitIndexAt(state.field(layoutField), from))
      if (u.info ? u.kind === 'p' || u.kind === 'h' : !u.box) view.dispatch({ effects: setPending.of([...next, style]) })
      return true
    }
  }

  const changes: ChangeSpec[] = [], done = new Set<number>()
  const drop = (a: number, b: number) => { if (!done.has(a)) { done.add(a); changes.push({ from: a, to: b }) } }
  const wrapped: Segment[] = []
  for (const s of segments(state, from, to)) {
    if (on) {
      for (const x of spansAt(state, s)) {
        const part = x.name === node && trim(state, Math.max(s.from, x.start), Math.min(s.to, x.end))
        if (!part) continue
        const own = state.sliceDoc(x.from, x.start)
        if (bare(state, x.start, part.from)) drop(x.from, x.start)
        else changes.push({ from: part.from - /\s*$/.exec(state.sliceDoc(x.start, part.from))![0].length, insert: own })
        if (bare(state, part.to, x.end)) drop(x.end, x.to)
        else changes.push({ from: part.to + /^\s*/.exec(state.sliceDoc(part.to, x.end))![0].length, insert: own })
      }
      continue
    }
    for (let part of fit(state, s, node)) {
      // Take in phrases that already have the style, then put one pair of marks around all of it.
      for (const x of spansAt(state, part)) if (x.name === node && x.from <= part.to && x.to >= part.from) {
        part = { from: Math.min(part.from, x.from), to: Math.max(part.to, x.to) }
        drop(x.from, x.start)
        drop(x.end, x.to)
      }
      const last = wrapped.at(-1)
      if (last && last.to >= part.from) last.to = Math.max(last.to, part.to)
      else wrapped.push(part)
    }
  }
  for (const w of wrapped) changes.push({ from: w.from, insert: mark }, { from: w.to, insert: mark })
  if (!changes.length) return true
  const set = state.changes(changes), { main } = state.selection
  const a = set.mapPos(main.from, 1), b = Math.max(a, set.mapPos(main.to, -1))
  view.dispatch({
    changes: set, selection: empty ? { anchor: a } : main.anchor <= main.head ? { anchor: a, head: b } : { anchor: b, head: a },
    scrollIntoView: true, userEvent: 'input.format',
  })
  return true
}

/** Puts the marks around the first text typed after choosing a style. */
const typing = EditorView.inputHandler.of((view, from, to, text) => {
  const styles = view.state.field(pending)
  if (!styles.length || !text || /\n/.test(text)) return false
  const lead = /^\s*/.exec(text)![0], rest = text.slice(lead.length)
  const open = rest && styles.map(s => STYLES[s].mark).join('')
  const close = rest && styles.map(s => STYLES[s].mark).reverse().join('')
  view.dispatch({
    changes: { from, to, insert: lead + open + rest + close },
    selection: { anchor: from + lead.length + open.length + rest.length },
    // Nothing but a space so far, so the styles still wait.
    effects: rest ? [] : setPending.of(styles),
    scrollIntoView: true, userEvent: 'input.type',
  })
  return true
})

export const formatting = [pending, typing]
