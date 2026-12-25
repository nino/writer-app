/** Numbers the footnotes, and finds out which line each one belongs to. A footnote is written
 * as `[^label]` in the text and `[^label]: …` in a paragraph of its own. That paragraph is not
 * shown where it is, but at the foot of the page. */
import type { Metrics } from './settings'
import type { Note, Part } from './paginate'
import { renumber, type Box, type Unit } from './units'
import { guessBreak, lineBreaks, measureBreaks } from './measure'

export interface Notes {
  /** The unit that holds the text of each footnote, by number less one. */
  at: number[]
  /** The units with a reference, and the notes that are referred to for the first time in them. */
  first: { i: number; notes: { id: number; pos: number }[] }[]
  /** Units that had to change. */
  changed: number[]
}

/** Gives references and footnotes their numbers, in order of first reference. Replaces units where these change. */
export function numberNotes(units: Unit[], m: Metrics): Notes {
  const texts: number[] = [], refs: number[] = []
  const labels = new Map<string, number>()
  for (let i = 0; i < units.length; i++) {
    const u = units[i]
    if (u.box?.label !== undefined) {
      texts.push(i)
      const label = (u.scope ?? '') + u.box.label
      if (!labels.has(label)) labels.set(label, i)
    } else if (u.info?.inline.notes) refs.push(i)
  }
  const at: number[] = [], first: Notes['first'] = [], changed: number[] = []
  const numbers = new Map<number, number>()
  for (const i of refs) {
    const u = units[i], notes: { id: number; pos: number }[] = []
    const mine = u.info!.inline.notes!.map(({ label, from }) => {
      const text = labels.get((u.scope ?? '') + label)
      if (text === undefined) return 0
      if (!numbers.has(text)) {
        numbers.set(text, at.push(text))
        notes.push({ id: at.length, pos: from })
      }
      return numbers.get(text)!
    })
    if (notes.length) first.push({ i, notes })
    if (mine.some((n, k) => n !== (u.numbers?.[k] ?? 0))) { units[i] = renumber(u, mine, m); changed.push(i) }
  }
  for (const i of texts) {
    const number = numbers.get(i) ?? 0
    if (units[i].number !== number) { units[i] = sizeNote({ ...units[i], number }, m); changed.push(i) }
  }
  return { at, first, changed }
}

/** A footnote takes up no room where it is written, unless nothing refers to it. */
export const sizeNote = (u: Unit, m: Metrics): Unit =>
  u.number ? { ...u, type: 'sep', h: 0 } : { ...u, type: 'block', h: m.sep + u.box!.lines! * m.note.line }

/** How many paragraphs are typeset at once to find the lines. The others follow in the background. */
const AT_ONCE = 20
export const needsBreaks = (u: Unit) => u.ready && u.n > 1 && !u.info!.breaks

/** For the page breaks: which notes belong to which typeset line. `near` is a unit close to the reader. */
export function noteLines(units: readonly Unit[], { at, first }: Notes, near: number): { lines: Map<number, Note[]>; loose: number } {
  const todo = first.filter(f => needsBreaks(units[f.i]))
  if (todo.length > AT_ONCE) todo.sort((a, b) => Math.abs(a.i - near) - Math.abs(b.i - near))
  measureBreaks(todo.slice(0, AT_ONCE).map(f => units[f.i]))
  const loose = todo.filter(f => needsBreaks(units[f.i])).length
  const lines = new Map(first.map(({ i, notes }): [number, Note[]] => {
    const u = units[i]
    const starts = u.ready && !needsBreaks(u) ? lineBreaks(u) : Array.from({ length: u.n - 1 }, (_, k) => guessBreak(u, k + 1))
    return [i, notes.map(({ id, pos }) => ({ id, n: units[at[id - 1]].box!.lines!, line: starts.filter(s => s <= pos).length }))]
  }))
  return { lines, loose }
}

/** One footnote. The number has a fixed width, so that it has no influence on the lines. */
export const noteHTML = (html: string, number: number | '') => `<p><span class="note-number">${number}</span>${html}</p>`

/** The foot of a page. A note that is split shows only its own lines on each. */
export function footHTML(parts: readonly Part[] | undefined, boxes: readonly Box[], m: Metrics): string {
  if (!parts?.length) return ''
  return `<div class="notes">${parts.map(({ id, from, to }) => `<div class="note" data-note="${id}" style="height:${(to - from) * m.note.line}px">`
    + `<div style="margin-top:${-from * m.note.line}px">${noteHTML(boxes[id - 1].html, id)}</div></div>`).join('')}</div>`
}
