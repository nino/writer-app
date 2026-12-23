/** Asks the browser where lines break, by typesetting them on a hidden sheet
 * with the same styles as the page but without any control characters. */
import type { Unit } from './units'
import { getMetrics } from './layout'
import { justify, setFontSheet } from './justify'
import { renderLine, runLength, unitStyle, visibleRuns } from './render'

let sheet: HTMLElement
export const setSheet = (el: HTMLElement) => { sheet = el; setFontSheet(el) }

/** Puts units on the hidden sheet. */
function typeset(units: readonly Unit[], from?: number, to?: number): HTMLElement[] {
  sheet.innerHTML = units.map(u => `<div class="${u.cls}" style="${unitStyle(u)}">${renderLine(u, from, to)}</div>`).join('')
  return [...sheet.children] as HTMLElement[]
}

/** Letters of these alphabets are at most about as wide as the font size. */
const NARROW = /^[ -\u024f\u2010-\u2026]*$/
/** Whether a unit fits on one line even if every letter is the widest there is. */
function fits(u: Unit): boolean {
  const { contentW, fontSize, heads } = getMetrics()
  const size = u.kind === 'h' ? Math.max(...heads.map(h => h.size)) : fontSize
  return (u.text.length - u.prefix.length) * size * 1.2 < contentW - u.indent - u.first - 24 && NARROW.test(u.text)
}

/** Justified paragraphs are broken here rather than by the browser. Returns whether that worked. */
function measureJustified(u: Unit): boolean {
  const lines = u.justify && justify(u)
  if (!lines) return false
  Object.assign(u.info!, lines, { n: lines.breaks.length + 1 })
  return true
}

/** Whether a unit has to be drawn line by line, with the word spacing of each. */
export const isStretched = (u: Unit) => u.justify && (u.info!.n > 1 || !!u.info!.spacing?.[0])

/** Finds out how many lines each unit takes, in one browser layout. */
export function measureLines(units: readonly Unit[]) {
  const todo: Unit[] = []
  for (const u of units) if (u.info && !u.info.n) {
    if (fits(u)) u.info.n = 1
    else if (!measureJustified(u)) todo.push(u)
  }
  if (!todo.length) return
  const els = typeset(todo)
  const heights = els.map(e => e.offsetHeight)
  todo.forEach((u, i) => { u.info!.n = Math.max(1, Math.round((heights[i] - u.padTop) / u.lh)) })
  sheet.replaceChildren()
}

/** Finds the line breaks of several units, in one browser layout. */
export function measureBreaks(units: readonly Unit[]) {
  const todo = [...new Map(units.filter(u => u.info && u.info.n > 1 && !u.info.breaks).map(u => [u.info!, u])).values()]
  if (!todo.length) return
  const els = typeset(todo)
  todo.forEach((u, i) => Object.assign(u.info!, readBreaks(u, els[i], u.prefix.length, u.text.length)))
  sheet.replaceChildren()
}

/** Shorter text than this is typeset from scratch when it changes. */
const LONG = 1500

/** Measures a long paragraph after an edit, given what it was before. Only the lines
 * around the edit are typeset, up to where a line starts at the same word as it used to. */
export function measureEdited(u: Unit, old: Unit) {
  const { info } = u, was = old.info
  if (info && !info.n && u.text.length >= LONG && measureJustified(u)) return
  if (!info || info.n || !was?.breaks || u.text.length < LONG) return
  if (old.cls !== u.cls || old.first !== u.first || old.indent !== u.indent || old.justify !== u.justify || old.prefix.length !== u.prefix.length) return
  const a = old.text, b = u.text
  const shift = b.length - a.length, most = Math.min(a.length, b.length)
  let head = 0, tail = 0
  while (head < most && a[head] === b[head]) head++
  while (tail < most - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++
  // The styles must have moved along with the text, or lines elsewhere may break differently.
  const oldEnd = a.length - tail
  const moved = (p: number, start: boolean) => p < head || (p === head && start && p < oldEnd) ? p : p >= oldEnd ? p + shift : NaN
  const same = (x: { from: number; to: number; cls?: string; text?: string }, y: typeof x) => moved(x.from, true) === y.from && moved(x.to, false) === y.to && x.cls === y.cls && x.text === y.text
  for (const k of ['marks', 'hides'] as const) {
    const x = was.inline[k], y = info.inline[k]
    if (x.length !== y.length || !x.every((m, i) => same(m, y[i]))) return
  }

  let first = 0
  while (first < was.breaks.length && was.breaks[first] <= head) first++
  // A word that got shorter may fit on the line before.
  first = Math.max(0, first - 1)
  const from = first ? was.breaks[first - 1] : u.prefix.length
  if (from > head) return
  const typical = Math.ceil(a.length / was.n)
  const known = new Map(was.breaks.map((p, i) => [p + shift, i]))
  for (let lines = 6; ; lines *= 4) {
    const to = Math.min(b.length, b.length - tail + typical * lines)
    const [el] = typeset([{ ...u, first: first ? 0 : u.first }], from, to)
    const { breaks, spacing } = readBreaks(u, el, from, to)
    sheet.replaceChildren()
    const meet = breaks.findIndex(p => p > b.length - tail && known.has(p))
    if (meet < 0 && to < b.length) continue
    const rest = meet < 0 ? was.breaks.length : known.get(breaks[meet])! + 1
    const upTo = meet < 0 ? breaks.length : meet + 1
    info.breaks = [...was.breaks.slice(0, first), ...breaks.slice(0, upTo), ...was.breaks.slice(rest).map(p => p + shift)]
    info.spacing = u.justify ? [...was.spacing!.slice(0, first), ...spacing.slice(0, upTo), ...was.spacing!.slice(rest)] : []
    info.n = info.breaks.length + 1
    return
  }
}

/** Offsets within the unit's source at which its second, third, … typeset lines start. */
export function lineBreaks(u: Unit): number[] {
  const { info } = u
  if (!info) return []
  if (!info.n) measureLines([u])
  if (info.n > 1 && !info.breaks) measureBreaks([u])
  return info.breaks ?? []
}

/** Roughly where a typeset line starts, for a unit that has not been measured. */
export const guessBreak = (u: Unit, line: number) =>
  Math.floor(u.prefix.length + ((u.text.length - u.prefix.length) / u.n) * line)

/** Reads the breaks of an element that shows the text of `u` between two offsets. */
function readBreaks(u: Unit, el: HTMLElement, from: number, to: number): { breaks: number[]; spacing: number[] } {
  const nodes: { node: globalThis.Text; start: number }[] = []
  let length = 0
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
  while (walker.nextNode()) {
    const node = walker.currentNode as globalThis.Text
    nodes.push({ node, start: length })
    length += node.length
  }
  const box = el.getBoundingClientRect()
  const top = box.top + u.padTop
  const n = Math.max(1, Math.round((box.height - u.padTop) / u.lh))
  const range = document.createRange()
  const rectOf = (i: number) => {
    let a = 0, b = nodes.length - 1
    while (a < b) {
      const mid = (a + b + 1) >> 1
      if (nodes[mid].start <= i) a = mid
      else b = mid - 1
    }
    const { node, start } = nodes[a]
    range.setStart(node, i - start)
    range.setEnd(node, i - start + 1)
    const rects = range.getClientRects()
    let r = rects[rects.length - 1]
    for (let j = rects.length - 1; j >= 0; j--) if (rects[j].width > 0) { r = rects[j]; break }
    return r
  }
  const lineOf = (i: number) => {
    const r = rectOf(i)
    return r ? Math.floor((r.top + r.height / 2 - top) / u.lh) : 0
  }
  const all = el.textContent!
  const spacing: number[] = []

  // Position in the source just after the i-th visible character. Asked for in rising order.
  const runs = visibleRuns(u.info!.inline, from, to)
  let run = 0, passed = 0
  const after = (i: number) => {
    while (run < runs.length && i - passed >= runLength(runs[run])) passed += runLength(runs[run++])
    if (run === runs.length) return to
    return runs[run].text === undefined ? runs[run].from + i - passed + 1 : runs[run].to
  }

  const breaks: number[] = []
  let lo = 0, lineStart = 0
  const typical = Math.ceil(length / n)
  for (let line = 1; line < n; line++) {
    // Lines are about equally long, so look near the expected end first.
    let hi = length
    for (let step = typical; ; step *= 2) {
      const guess = lineStart + step + 8
      if (guess >= length) break
      if (lineOf(guess) >= line) { hi = guess; break }
      lo = guess + 1
    }
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (lineOf(mid) >= line) hi = mid
      else lo = mid + 1
    }
    if (lo >= length || lo === 0) break
    if (u.justify) {
      let end = lo - 1 // last printing character before the break
      while (end > lineStart && /\s/.test(all[end])) end--
      const spaces = all.slice(lineStart, end + 1).match(/[ \u00a0]/g)?.length ?? 0
      const r = spaces ? rectOf(end) : null
      spacing.push(r ? Math.max(0, Math.floor(((box.right - r.right) / spaces) * 1000) / 1000) : 0)
    }
    lineStart = lo
    breaks.push(after(lo - 1))
  }
  return { breaks, spacing }
}

/** The typeset lines of a unit: source offsets and extra word spacing. The last line is never stretched, but can be shrunk. */
export function typesetLines(u: Unit): { from: number; to: number; spacing: number; hyphen: boolean }[] {
  const at = [u.prefix.length, ...lineBreaks(u), u.text.length]
  return at.slice(0, -1).map((from, i) => ({ from, to: at[i + 1], spacing: (u.justify && u.info?.spacing?.[i]) || 0, hyphen: !!u.info?.hyphens?.includes(at[i + 1]) }))
}
