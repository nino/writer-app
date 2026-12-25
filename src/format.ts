/** Bold, headings, quotations and so on, as buttons and shortcuts.
 *
 * Inline marks cannot span lines or overlap halfway in markdown, so a selection is cut
 * into segments that can each be wrapped, and marks already there are merged. */
import { smartQuote } from './smart'
import { StateEffect, StateField, type ChangeSpec, type EditorState } from '@codemirror/state'
import { EditorView, type Command } from '@codemirror/view'
import { layoutField, openBox, place, unitIndexAt, type Placed } from './layout'
import type { Unit } from './units'
import { editNote, noteAt } from './reveal'
import { noteLabel } from './markdown'

export type Style = 'bold' | 'italic' | 'strike' | 'code'
export type BlockStyle = 'h1' | 'h2' | 'h3' | 'quote' | 'codeblock'
const STYLES: Record<Style, { node: string; cls: string; mark: string }> = {
  bold: { node: 'StrongEmphasis', cls: 't-strong', mark: '**' },
  italic: { node: 'Emphasis', cls: 't-em', mark: '*' },
  strike: { node: 'Strikethrough', cls: 't-del', mark: '~~' },
  code: { node: 'InlineCode', cls: 't-code', mark: '`' },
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
    if (!u.info || u.virtual || (u.kind !== 'p' && u.kind !== 'h')) continue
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
    for (const m of marks) if (from + m.to > at && (from + m.from <= at || /^[\s*_~`]*$/.test(state.sliceDoc(at, from + m.from)))) at = from + m.to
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
function spansAt(state: EditorState, s: Segment, own: string): Span[] {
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
      const marks = node.getChildren(name === 'Link' || name === 'Image' ? 'LinkMark' : name === 'Strikethrough' ? 'StrikethroughMark'
        : name === 'InlineCode' && own === name ? 'CodeMark' : 'EmphasisMark')
      const whole = marks.length < 2
      out.push({ name, from: base + from, to: base + to, start: base + (whole ? to : marks[0].to), end: base + (whole ? from : marks[name === 'Link' ? 1 : marks.length - 1].from) })
      // What cannot be wrapped from inside counts as one piece.
      return !whole
    },
  })
  return out
}

/** Whether nothing but control characters lies between two positions. */
const bare = (state: EditorState, a: number, b: number) => a >= b || /^[*_~`]*$/.test(state.sliceDoc(a, b))

/** Cuts or widens a segment so that no element other than `node` overlaps it halfway. */
function fit(state: EditorState, s: Segment, node: string): Segment[] {
  let { from, to } = s
  for (let again = true; again;) {
    again = false
    for (const x of spansAt(state, { from, to }, node)) {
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
    const around = spansAt(state, { from, to }, node).find(x => x.name === node && x.from < from && x.to > from)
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
      for (const x of spansAt(state, s, node)) {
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
      for (const x of spansAt(state, part, node)) {
        const same = x.name === node && x.from <= part.to && x.to >= part.from
        // Inside code, other marks would show as they are.
        const lost = style === 'code' && /Emphasis|Strike/.test(x.name) && x.from >= part.from && x.to <= part.to
        if (!same && !lost) continue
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
  // New marks stay outside the selection, also where they take the place of others.
  const a = wrapped[0]?.from === main.from ? set.mapPos(main.from, -1) + mark.length : set.mapPos(main.from, 1), b = Math.max(a, set.mapPos(main.to, -1))
  view.dispatch({
    changes: set, selection: empty ? { anchor: a } : main.anchor <= main.head ? { anchor: a, head: b } : { anchor: b, head: a },
    scrollIntoView: true, userEvent: 'input.format',
  })
  return true
}

/** Puts the marks around the first text typed after choosing a style. */
const typing = EditorView.inputHandler.of((view, from, to, text) => {
  // Code goes innermost, as nothing else applies inside it.
  const styles = [...view.state.field(pending)].sort((a, b) => +(a === 'code') - +(b === 'code'))
  if (!styles.length || !text || /\n/.test(text)) return false
  if (!styles.includes('code')) text = smartQuote(view.state, from, text)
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

// ---- whole lines

/** The selected lines that have text, or the one with the cursor. */
function selected(state: EditorState): Placed[] {
  const l = state.field(layoutField), { from, to } = state.selection.main
  const out: Placed[] = []
  for (let i = unitIndexAt(l, from); i < l.units.length && l.starts[i] <= to; i++) if (!l.units[i].virtual) out.push(place(l, i))
  const text = out.filter(({ u }) => u.kind !== 'sep' && u.kind !== 'tail' && u.kind !== 'empty')
  return text.length ? text : out.slice(0, 1)
}

const isCode = (u: Unit) => u.kind === 'code' || u.kind === 'fence'

export function hasBlock(state: EditorState, style: BlockStyle): boolean {
  if (state.field(openBox)) return false
  return selected(state).every(({ u }) => style === 'quote' ? u.quote > 0 : style === 'codeblock' ? isCode(u) : u.kind === 'h' && u.cls.includes(`u-${style}`))
}

/** The marks of the quotations around a line. */
const quoteMarks = (text: string) => /^(?: {0,3}>[ \t]?)*/.exec(text)![0]

/** Widens the selected lines to whole paragraphs and code blocks. */
function paragraphs(state: EditorState, lines: readonly Placed[]): Segment {
  const { doc } = state
  let from = doc.lineAt(lines[0].from).number, to = doc.lineAt(lines[lines.length - 1].to).number
  const l = state.field(layoutField)
  const blank = (n: number) => /^[\s>]*$/.test(doc.line(n).text)
  const grow = (n: number) => {
    const { u, from: at } = place(l, unitIndexAt(l, doc.line(n).from))
    if (!u.group) return
    from = Math.min(from, doc.lineAt(at + u.group.from).number)
    to = Math.max(to, doc.lineAt(at + u.group.to).number)
  }
  grow(from); grow(to)
  if (!blank(from)) while (from > 1 && !blank(from - 1)) { from--; grow(from) }
  if (!blank(to)) while (to < doc.lines && !blank(to + 1)) { to++; grow(to) }
  return { from, to }
}

export const toggleBlock = (style: BlockStyle): Command => view => {
  const { state } = view, { doc } = state
  if (state.field(openBox)) return false
  const on = hasBlock(state, style), lines = selected(state), { main } = state.selection
  const changes: { from: number; to?: number; insert?: string }[] = []
  let selection: { anchor: number; head?: number } | undefined

  if (style === 'quote') {
    const { from, to } = paragraphs(state, lines)
    for (let n = from; n <= to; n++) {
      const line = doc.line(n)
      if (!on) changes.push({ from: line.from, insert: line.length ? '> ' : from === to ? '> ' : '>' })
      else {
        const m = /^ {0,3}>[ \t]?/.exec(line.text)
        if (m) changes.push({ from: line.from, to: line.from + m[0].length })
      }
    }
  } else if (style === 'codeblock' && on) {
    const done = new Set<number>()
    for (const { u, from } of lines) {
      if (!u.group) {
        // Code marked by indenting it.
        const m = /^(?: {4}|\t)/.exec(u.text)
        if (m) changes.push({ from, to: from + m[0].length })
        continue
      }
      const first = doc.lineAt(from + u.group.from), last = doc.lineAt(from + u.group.to)
      if (done.has(first.from)) continue
      done.add(first.from)
      const closed = last.number > first.number && /^[\s>]*(?:`{3,}|~{3,})\s*$/.test(last.text)
      if (last.number === first.number || (closed && last.number === first.number + 1)) changes.push({ from: first.from, to: last.to })
      else {
        changes.push({ from: first.from, to: first.to + 1 })
        if (closed) changes.push({ from: last.from - 1, to: last.to })
      }
    }
  } else if (style === 'codeblock') {
    const all = paragraphs(state, lines)
    const a = main.empty ? doc.line(all.from) : doc.lineAt(lines[0].from), b = main.empty ? doc.line(all.to) : doc.lineAt(lines[lines.length - 1].to)
    // Longer than any fence in the text itself.
    const ticks = Math.max(2, ...(doc.sliceString(a.from, b.to).match(/`{3,}/g) ?? []).map(t => t.length))
    const lead = quoteMarks(a.text), fence = lead + '`'.repeat(ticks + 1), open = fence + '\n'
    changes.push({ from: a.from, insert: open }, { from: b.to, insert: '\n' + fence })
    selection = { anchor: Math.max(main.anchor, a.from) + open.length, head: Math.max(main.head, a.from) + open.length }
  } else {
    for (const { u, from, to } of lines) {
      if (u.kind !== 'p' && u.kind !== 'h' && u.kind !== 'empty') continue
      const text = doc.sliceString(from, to), lead = quoteMarks(text).length
      const old = /^\s*(?:(?:[-*+]|\d{1,9}[.)])\s+(?:\[[ xX]\]\s+)?)?(?:#{1,6}(?:\s+|$))?/.exec(text.slice(lead))![0]
      changes.push({ from: from + lead, to: from + lead + old.length, insert: on ? '' : '#'.repeat(+style[1]) + ' ' })
      // A heading can also be made by underlining it.
      if (u.kind === 'h' && !old.includes('#')) {
        const line = doc.lineAt(to)
        const under = line.number < doc.lines ? doc.line(line.number + 1) : null
        if (under && /^[\s>]*(?:=+|-+)\s*$/.test(under.text)) changes.push({ from: line.to, to: under.to })
      }
    }
  }
  if (!changes.length) return true
  const set = state.changes(changes)
  view.dispatch({
    changes: set, selection: selection ?? { anchor: set.mapPos(main.anchor, 1), head: set.mapPos(main.head, 1) },
    scrollIntoView: true, userEvent: 'input.format',
  })
  return true
}

/** Adds a footnote at the cursor and opens it. On an existing reference, opens that one. */
const footnote: Command = view => {
  const { state } = view, { doc } = state
  if (state.field(openBox)) return false
  const { head, to: pos } = state.selection.main
  const known = noteAt(state, head)
  if (known) { editNote(view, known); return true }
  const l = state.field(layoutField), { u, from } = place(l, unitIndexAt(l, pos))
  if ((u.kind !== 'p' && u.kind !== 'h') || pos < from + u.prefix.length) return true
  const used = new Set(l.units.flatMap(u => u.box?.label ?? u.info?.inline.notes?.map(n => noteLabel(n.label)) ?? []))
  let n = 1
  while (used.has(String(n))) n++
  // The text goes below the block with the cursor, after any other footnotes there.
  let i = l.blocks.findLastIndex(b => b.from <= pos)
  while (l.blocks[i + 1]?.tree.type.name === 'FootnoteDefinition') i++
  const { tree, from: start } = l.blocks[i]
  const end = doc.lineAt(Math.max(pos, start + doc.sliceString(start, start + tree.length).trimEnd().length)).to
  const mark = `[^${n}]`, text = `\n\n${mark}: `
  const after = end < doc.length && doc.lineAt(end + 1).length ? '\n' : ''
  view.dispatch({
    changes: [{ from: pos, insert: mark }, { from: end, insert: text + after }],
    selection: { anchor: end + mark.length + text.length }, userEvent: 'input',
  })
  view.focus()
  return true
}

interface Button { id: Style | BlockStyle | 'footnote'; key: string; run: Command; on: (state: EditorState) => boolean }
const inline = (id: Style, key: string): Button => ({ id, key, run: toggle(id), on: s => hasStyle(s, id) })
const block = (id: BlockStyle, key: string): Button => ({ id, key, run: toggleBlock(id), on: s => hasBlock(s, id) })
/** Everything the toolbar offers, by the ids of its buttons. */
export const BUTTONS: readonly Button[] = [
  block('h1', 'Mod-Alt-1'), block('h2', 'Mod-Alt-2'), block('h3', 'Mod-Alt-3'),
  inline('bold', 'Mod-b'), inline('italic', 'Mod-i'), inline('strike', 'Mod-Shift-x'), inline('code', 'Mod-e'),
  block('quote', 'Mod-Shift-.'), block('codeblock', 'Mod-Alt-c'),
  { id: 'footnote', key: 'Mod-Alt-f', run: footnote, on: s => !s.field(openBox) && noteAt(s, s.selection.main.head) > 0 },
]
const mac = /Mac|iP/.test(navigator.platform)
/** A shortcut as people write it. */
export const keyName = (key: string) => {
  const parts = key.split('-').map(p => p.length === 1 ? p.toUpperCase() : p)
  if (!mac) return parts.map(p => p === 'Mod' ? 'Ctrl' : p).join('+')
  const order = ['Alt', 'Shift', 'Mod']
  return parts.sort((a, b) => (order.indexOf(a) + 4) % 4 - (order.indexOf(b) + 4) % 4).map(p => ({ Mod: '⌘', Shift: '⇧', Alt: '⌥' })[p] ?? p).join('')
}
