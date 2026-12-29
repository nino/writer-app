import { inStrip } from './spread'
import { EditorSelection, Prec, type SelectionRange } from '@codemirror/state'
import { EditorView, keymap, type Command } from '@codemirror/view'
import { BUTTONS } from './format'
import { layoutField, place, unitAt, unitIndexAt, type Layout } from './layout'
import type { Unit } from './units'
import { lineBreaks } from './measure'

/** Return starts a new paragraph, which in markdown takes a blank line. */
const enter: Command = view => {
  const { state } = view
  const { from, to } = state.selection.main
  const line = state.doc.lineAt(from)
  const { u, from: start } = unitAt(state, from)
  const before = line.text.slice(0, from - line.from)
  const insert = (text: string, a = from, b = to) => {
    view.dispatch({ changes: { from: a, to: b, insert: text }, selection: { anchor: a + text.length }, scrollIntoView: true, userEvent: 'input' })
    return true
  }
  if (u.kind === 'code' || u.kind === 'fence') return insert('\n' + /^\s*/.exec(before)![0])
  if (/^\s*(```|~~~)/.test(line.text) || (/^\s*\|/.test(line.text) && from === line.to)) return insert('\n')

  if (u.prefix.length && u.kind !== 'h' && from >= start + u.prefix.length) {
    const prefix = line.text.slice(0, u.prefix.length)
    if (!line.text.slice(u.prefix.length).trim()) {
      // An empty item ends the list or quote.
      const lead = line.number > 1 && state.doc.line(line.number - 1).length ? '\n' : ''
      return insert(lead, line.from, line.to)
    }
    if (u.prefix.bullet) {
      const next = prefix.replace(/\[[xX]\]/, '[ ]').replace(/\d+(?=[.)]\s)/, n => String(+n + 1))
      return insert('\n' + next)
    }
    if (u.quote) return insert('\n' + prefix.trimEnd() + '\n' + prefix)
  }
  const spaces = /^[ \t]*/.exec(state.sliceDoc(to, line.to))![0].length
  view.dispatch({
    changes: { from, to: to + (to <= line.to ? spaces : 0), insert: '\n\n' },
    selection: { anchor: from + 2 }, scrollIntoView: true, userEvent: 'input',
  })
  return true
}

/** Shift-Return is a line break within the paragraph. */
const lineBreak: Command = view => {
  const { from, to } = view.state.selection.main
  const { u, from: start } = unitAt(view.state, from)
  const text = u.kind === 'p' && from > start + u.prefix.length ? '\\\n' : '\n'
  view.dispatch({ changes: { from, to, insert: text }, selection: { anchor: from + text.length }, scrollIntoView: true, userEvent: 'input' })
  return true
}

/** At the start of a list item or heading, Backspace removes the markup. */
const backspace: Command = view => {
  const { main } = view.state.selection
  if (!main.empty) return false
  const { u, from } = unitAt(view.state, main.head)
  if (!u.prefix.length || main.head !== from + u.prefix.length) return false
  view.dispatch({ changes: { from, to: main.head }, userEvent: 'delete.backward' })
  return true
}

/** Moves one typeset line, keeping the column, across paragraph spacing and page gaps. */
function vertical(view: EditorView, range: SelectionRange, dir: 1 | -1, reach = 0): SelectionRange {
  // With a held key, the last scroll may not have been processed yet; this makes the next read do so.
  view.requestMeasure()
  const start = view.coordsAtPos(range.head, range.assoc || 1)
  if (!start) return view.moveVertically(range, dir > 0)
  const l = view.state.field(layoutField)
  const left = view.contentDOM.getBoundingClientRect().left
  const goal = range.goalColumn ?? (start.left - left) / view.scaleX
  const x = left + goal * view.scaleX
  const here = unitIndexAt(l, range.head)
  // Points between two sheets belong to no line, so they are passed over.
  const gaps = [...view.contentDOM.querySelectorAll('.gap')].map(g => g.getBoundingClientRect())
  for (let d = Math.max(4, reach); d < reach + 1400; d += 5) {
    const y = dir > 0 ? start.bottom + d * view.scaleY : start.top - d * view.scaleY
    if (gaps.some(g => y > g.top - 1 && y < g.bottom + 1)) continue
    const at = view.posAndSideAtCoords({ x, y }, false)
    const { u, i, from: first, to: last } = place(l, unitIndexAt(l, at.pos))
    if (u.kind === 'sep' || u.kind === 'tail' || (dir > 0 ? at.pos < range.head : at.pos > range.head)) continue
    const { from, to } = view.viewport
    if (!u.box && u.n > 1 && (last <= from || first >= to)) {
      // Not drawn yet, so the position is a guess. The layout knows which line comes next.
      const edge = first + (dir < 0 ? lineBreaks(u).at(-1) ?? 0 : u.prefix.length)
      view.dispatch({ effects: EditorView.scrollIntoView(edge) })
      const c = view.coordsAtPos(edge, 1)
      const near = c && view.posAndSideAtCoords({ x: view.contentDOM.getBoundingClientRect().left + goal * view.scaleX, y: (c.top + c.bottom) / 2 }, false)
      return EditorSelection.cursor(near?.pos ?? edge, near?.assoc ?? 1, undefined, goal)
    }
    if (!u.box || i === here) {
      if (at.pos === range.head) continue
      const c = view.coordsAtPos(at.pos, at.assoc)
      if (c && Math.abs((c.top + c.bottom) / 2 - (start.top + start.bottom) / 2) < (start.bottom - start.top) / 2) continue
    }
    return EditorSelection.cursor(at.pos, at.assoc, undefined, goal)
  }
  return EditorSelection.cursor(dir > 0 ? view.state.doc.length : 0, dir, undefined, goal)
}

const go = (dir: 1 | -1, extend: boolean, page = false): Command => view => {
  const { main } = view.state.selection
  const reach = page ? (view.scrollDOM.clientHeight * 0.8) : 0
  const from = !extend && !main.empty && !page ? EditorSelection.cursor(dir > 0 ? main.to : main.from) : main
  const to = inStrip(() => vertical(view, from, dir, reach))
  const next = extend ? EditorSelection.range(main.anchor, to.head, to.goalColumn) : to
  // A bare range would be read as anchor and head only, and the column to return to would be lost.
  view.dispatch({ selection: EditorSelection.create([next]), scrollIntoView: true, userEvent: 'select' })
  return true
}

/** Lines to stop at. Boxes would open their source, so they are passed over. */
const isText = (u?: Unit) => !!u && !u.virtual && (u.kind === 'code' || ((u.kind === 'p' || u.kind === 'h') && (!!u.prefix.bullet || u.text.length > u.prefix.length)))
/** Whether a line belongs to the same paragraph or code block as the one before it. */
const continues = (l: Layout, i: number) => {
  const u = l.units[i], prev = l.units[i - 1]
  return isText(u) && isText(prev) && u.kind === prev.kind && u.quote === prev.quote && u.kind !== 'h' && !u.prefix.bullet
}

/** To the end of the paragraph or the start of it, or if already there, that of the next one. */
const paragraph = (dir: 1 | -1, extend: boolean): Command => view => {
  const { main } = view.state.selection, l = view.state.field(layoutField)
  const pos = extend ? main.head : dir > 0 ? main.to : main.from
  let to = pos
  for (let i = unitIndexAt(l, pos); i >= 0 && i < l.units.length; i += dir) {
    if (!isText(l.units[i]) || continues(l, dir > 0 ? i + 1 : i)) continue
    const { u, from, to: end } = place(l, i), edge = dir > 0 ? end : from + u.prefix.length
    if (dir > 0 ? edge > pos : edge < pos) { to = edge; break }
  }
  view.dispatch({ selection: extend ? EditorSelection.range(main.anchor, to) : EditorSelection.cursor(to, -dir), scrollIntoView: true, userEvent: 'select' })
  // Also without a next one, because the editor’s own command for these keys moves the line.
  return true
}

export const writingKeys = Prec.high(keymap.of([
  { key: 'Enter', run: enter, shift: lineBreak },
  { key: 'Backspace', run: backspace },
  { key: 'ArrowUp', run: go(-1, false), shift: go(-1, true) },
  { key: 'ArrowDown', run: go(1, false), shift: go(1, true) },
  { key: 'Alt-ArrowUp', run: paragraph(-1, false), shift: paragraph(-1, true) },
  { key: 'Alt-ArrowDown', run: paragraph(1, false), shift: paragraph(1, true) },
  { key: 'PageUp', run: go(-1, false, true), shift: go(-1, true, true) },
  { key: 'PageDown', run: go(1, false, true), shift: go(1, true, true) },
  ...BUTTONS.map(({ key, run }) => ({ key, run, preventDefault: true })),
]))
