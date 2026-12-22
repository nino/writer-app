/** Prepares a paragraph for `breakLines`: finds the places where it can break and the width of what is between them. */
import type { Unit } from './units'
import { getMetrics } from './layout'
import { breakLines, type Point } from './linebreak'
import { pieces } from './render'

const context = document.createElement('canvas').getContext('2d')!
context.fontKerning = 'normal'

/** The font for each combination of inline styles, as the stylesheet has it. */
let fonts = new Map<string, string>()
let fontsFor: unknown = null
/** Width of every word seen so far, for each font. */
const widths = new Map<string, Map<string, number>>()

let sheet: HTMLElement
export const setFontSheet = (el: HTMLElement) => { sheet = el }

function fontOf(cls: string): string {
  if (fontsFor !== getMetrics()) { fontsFor = getMetrics(); fonts = new Map() }
  let font = fonts.get(cls)
  if (!font) {
    const el = sheet.appendChild(document.createElement('span'))
    el.className = cls
    const s = getComputedStyle(el)
    fonts.set(cls, font = `${s.fontStyle} ${s.fontWeight} ${s.fontSize} ${s.fontFamily}`)
    el.remove()
  }
  return font
}

function widthsOf(font: string) {
  let known = widths.get(font)
  if (!known || known.size > 50_000) widths.set(font, known = new Map())
  return (text: string) => {
    let w = known.get(text)
    if (w === undefined) {
      context.font = font
      known.set(text, w = context.measureText(text).width)
    }
    return w
  }
}

/** Scripts that break between letters or run from right to left, and characters
 * that only matter for line breaking. These are left to the browser. */
const FOREIGN = /[\t\u00ad\u0590-\u08ff\u0e00-\u0eff\u1000-\u109f\u1780-\u17ff\u200b\u2028\u2029\u2e80-\u9fff\uac00-\ud7af\ud840-\ud87f\uf900-\ufaff\uff00-\uffef]/
/** Where a word may break: after a hyphen or slash before a letter, or after a dash. */
const IN_WORD = /(?<=[\p{L}\p{N}])(?:[-/](?=\p{L})|[–—](?=[\p{L}\p{N}]))/gu

/** Breaks a justified paragraph into lines, or returns null if that is better left to the browser. */
export function justify(u: Unit): { breaks: number[]; spacing: number[] } | null {
  const { text } = u, { contentW } = getMetrics()
  if (FOREIGN.test(text)) return null
  const points: Point[] = [{ end: 0, start: 0, endSpaces: 0, startSpaces: 0, inWord: false }]
  /** The offset in the source where the line after each point starts. */
  const offsets = [u.prefix.length]
  let x = 0, spaces = 0, open = false
  for (const { from, to, marks } of pieces(u.info!.inline, u.prefix.length, text.length)) {
    const width = widthsOf(fontOf(marks.map(m => m.cls).join(' ')))
    for (const { 0: part, index } of text.slice(from, to).matchAll(/ +|[^ ]+/g)) {
      const at = from + index
      if (part[0] === ' ') {
        // A line that ends here ends before the first of the spaces.
        if (!open) points.push({ end: x, start: 0, endSpaces: spaces, startSpaces: 0, inWord: false })
        x += width(' ') * part.length
        spaces += part.length
        open = true
        const p = points[points.length - 1]
        p.start = x
        p.startSpaces = spaces
        offsets[points.length - 1] = at + part.length
        continue
      }
      open = false
      for (const m of part.matchAll(IN_WORD)) {
        const end = x + width(part.slice(0, m.index + 1))
        points.push({ end, start: end, endSpaces: spaces, startSpaces: spaces, inWord: true })
        offsets.push(at + m.index + 1)
      }
      x += width(part)
      // These stretch like other spaces, but a line cannot end there.
      for (const c of part) if (c === '\u00a0') spaces++
    }
  }
  if (!open) points.push({ end: x, start: x, endSpaces: spaces, startSpaces: spaces, inWord: false })
  const lines = breakLines(points, contentW - u.indent - u.first, contentW - u.indent, widthsOf(fontOf(''))(' '))
  return lines && {
    breaks: lines.slice(0, -1).map(l => offsets[l.to]),
    // Rounded down, so that no line is ever wider than the column.
    spacing: lines.map(l => Math.floor(l.spacing * 1000) / 1000),
  }
}
