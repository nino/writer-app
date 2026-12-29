/** Typographic quotes, dashes and ellipses in the editor: while typing, or in the whole document at once. */
import { Prec, type ChangeSpec, type EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { isolateHistory } from '@codemirror/commands'
import { frontMatter } from './markdown'
import { definitions, ONLY_MARKS, turn, type Edit, type smarten } from './quotes'
import { layoutField, openBox, unitAt } from './layout'

/** Converts the whole document and returns how many places changed. */
export function convert(view: EditorView, how: typeof smarten): number {
  const { state } = view, front = frontMatter(state.doc)?.to ?? -1
  const changes: Edit[] = []
  const blocks = state.field(layoutField).blocks.filter(b => b.from > front)
  const read = (b: typeof blocks[number]) => state.sliceDoc(b.from, b.from + b.tree.length)
  const defined = new Set(blocks.flatMap(b => definitions(b, read(b))))
  for (const b of blocks) {
    for (const e of how(b, read(b), defined)) changes.push({ from: b.from + e.from, to: b.from + e.to, insert: e.insert })
  }
  if (changes.length) view.dispatch({ changes, userEvent: 'input.format', annotations: isolateHistory.of('full') })
  return changes.length
}

/** Whether text typed at `pos` is prose. */
function isProse(state: EditorState, pos: number): boolean {
  if (state.field(openBox, false)) return false
  // The source of a footnote has an editor without pages.
  if (!state.field(layoutField, false)) return !unfinished(state.sliceDoc(state.doc.lineAt(pos).from, pos))
  const { u, from } = unitAt(state, pos)
  if (u.box || u.kind === 'code' || u.kind === 'fence') return false
  const at = pos - from, before = u.text.slice(0, at)
  if (u.info?.inline.marks.some(m => m.cls === 't-code' && m.from < at && m.to >= at)) return false
  return !unfinished(before)
}

/** Whether the text ends inside a tag, a comment, a link address, a footnote’s label, the name of a linked file or code. */
const unfinished = (before: string) =>
  /<[a-z!/][^>]*$/i.test(before) || /\]\([^)\s]*$/.test(before) || /\[\^[^\s\]]*$/.test(before) || /\[\[[^\]|]*$/.test(before) || /https?:\S*$/.test(before) || (before.match(/`/g)?.length ?? 0) % 2 === 1

let enabled = true
export const setSmart = (on: boolean) => { enabled = on }

/** `text` as it should be inserted, for typing that is handled elsewhere. */
export function smartQuote(state: EditorState, pos: number, text: string): string {
  if (!enabled || !/^["']$/.test(text) || !isProse(state, pos)) return text
  return whileTyping(state.sliceDoc(state.doc.lineAt(pos).from, pos), text)!.insert
}

/** The replacement for what was just typed, if any: `back` characters before the cursor become `insert`. */
function whileTyping(before: string, typed: string): { back: number; insert: string } | null {
  if (typed === '"' || typed === "'") {
    const seen = before.replace(/[*_~]+$/, '')
    const open = before.lastIndexOf('“') > before.lastIndexOf('”')
    return { back: 1, insert: turn(typed, seen.slice(-1), '', open, true) }
  }
  if (typed === '-') {
    if (ONLY_MARKS.test(before)) return null
    if (before.endsWith('–')) return { back: 2, insert: '—' }
    return /(?:^|[^-])-$/.test(before) && !before.endsWith('<!-') ? { back: 2, insert: '–' } : null
  }
  // After a backslash, the first dot is escaped. After an address, “…” would become part of it.
  if (typed === '.') return /(?:^|[^.\\])\.\.$/.test(before) && !/\bwww\.\S*$/i.test(before) ? { back: 3, insert: '…' } : null
  // A line that starts with a dash: only now is it clear that it is no rule.
  const m = /^[\s>]*(-{2,3})( ?)$/.exec(before)
  if (m && /[\p{L}\p{N}]/u.test(typed)) return { back: m[1].length + m[2].length + 1, insert: (m[1].length === 2 ? '–' : '—') + m[2] + typed }
  return null
}

export const smartTyping = Prec.low(EditorView.inputHandler.of((view, from, to, text) => {
  if (!enabled || text.length !== 1 || !/["'.\-\p{L}\p{N}]/u.test(text) || view.composing) return false
  const { state } = view, line = state.doc.lineAt(from)
  const change = whileTyping(state.sliceDoc(line.from, from), text)
  if (!change || !isProse(state, from)) return false
  // What was typed comes first, so that undo brings it back.
  view.dispatch({ changes: { from, to, insert: text }, selection: { anchor: from + 1 }, scrollIntoView: true, userEvent: 'input.type' })
  const spec: ChangeSpec = { from: from + 1 - change.back, to: from + 1, insert: change.insert }
  view.dispatch({ changes: spec, selection: { anchor: from + 1 - change.back + change.insert.length }, userEvent: 'input.format', annotations: isolateHistory.of('full') })
  return true
}))
