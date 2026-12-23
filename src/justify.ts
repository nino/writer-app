/** Prepares a paragraph for `breakLines`: finds the places where it can break and the width of what is between them. */
import type { Unit } from './units'
import { getMetrics } from './layout'
import { breakLines, type Point } from './linebreak'
import { pieces } from './render'
import { hyphenPoints } from './hyphenate'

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

interface Broken { breaks: number[]; spacing: number[]; hyphens: number[] }

/** Breaks a justified paragraph into lines, or returns null if that is better left to the browser.
 * Like TeX, it hyphenates only paragraphs that would have a loose line otherwise. */
export function justify(u: Unit): Broken | null {
  if (FOREIGN.test(u.text)) return null
  const { hyphens } = getMetrics()
  // Among this many lines there is always a loose one, so trying without hyphens would be wasted time.
  if (u.text.length > 5000) return split(u, hyphens)
  const whole = split(u, 'none')
  if (hyphens === 'none') return whole
  const loose = widthsOf(fontOf(''))(' ') / 2
  return whole?.spacing.every(s => s <= loose) ? whole : split(u, hyphens)
}

function split(u: Unit, lang: string): Broken | null {
  const { text } = u, { contentW } = getMetrics()
  const points: Point[] = [{ end: 0, start: 0, endSpaces: 0, startSpaces: 0, inWord: false }]
  /** The offset in the source where the line after each point starts. */
  const offsets = [u.prefix.length]
  const hyphenated = new Set<number>()
  const parts = pieces(u.info!.inline, u.prefix.length, text.length)
  const end = text.trimEnd().length
  const letter = (i: number | undefined) => i !== undefined && /\p{L}/u.test(text[i] ?? '')
  let x = 0, spaces = 0, open = false
  for (const [i, { from, to, marks, text: shown }] of parts.entries()) {
    const width = widthsOf(fontOf(marks.map(m => m.cls).join(' ')))
    if (shown !== undefined) { x += width(shown); open = false; continue }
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
      // Not in code or addresses, in a word that changes style halfway, or in the last word.
      const whole = lang !== 'none' && !marks.some(m => m.cls === 't-code' || m.cls === 't-tag') && at + part.length < end
        && !(index === 0 && letter(from) && letter(i ? parts[i - 1].to - 1 : undefined))
        && !(at + part.length === to && letter(to - 1) && letter(parts[i + 1]?.from))
      if (whole) for (const p of hyphenPoints(part, lang)) {
        const start = x + width(part.slice(0, p))
        points.push({ end: start + width('-'), start, endSpaces: spaces, startSpaces: spaces, inWord: true })
        offsets.push(at + p)
        hyphenated.add(at + p)
      }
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
  const breaks = lines?.slice(0, -1).map(l => offsets[l.to])
  return lines && {
    breaks: breaks!,
    hyphens: breaks!.filter(b => hyphenated.has(b)),
    // Rounded down, so that no line is ever wider than the column.
    spacing: lines.map(l => Math.floor(l.spacing * 1000) / 1000),
  }
}
