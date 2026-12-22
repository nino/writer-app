import { expect, test } from 'vitest'
import { breakLines, type Line, type Point } from '../src/linebreak.ts'

const SPACE = 4
/** Points for words of the given widths. A negative width joins the word to the one before with a hyphen. */
function paragraph(words: number[]): Point[] {
  const out: Point[] = [{ end: 0, start: 0, endSpaces: 0, startSpaces: 0, inWord: false }]
  let x = 0, spaces = 0
  words.forEach((w, i) => {
    x += Math.abs(w)
    const inWord = words[i + 1] < 0, last = i === words.length - 1
    const p = { end: x, endSpaces: spaces, inWord, start: 0, startSpaces: 0 }
    if (!inWord && !last) { x += SPACE; spaces++ }
    out.push({ ...p, start: x, startSpaces: spaces })
  })
  return out
}
/** The definition of the cost, written separately from the code under test. */
function cost(points: Point[], ends: number[], first: number, width: number): number {
  let sum = 0, before = 1, from = 0
  for (const to of ends) {
    const a = points[from], b = points[to], slack = (from ? width : first) - (b.end - a.start), spaces = b.endSpaces - a.startSpaces
    let r = slack < 0 ? (spaces ? slack / (spaces * SPACE / 3) : -Infinity) : slack / (Math.max(1, spaces) * SPACE / 2)
    if (r < -1 - 1e-9) return Infinity
    if (to === points.length - 1 && r > 0) r = 0
    const kind = r < -0.5 ? 0 : r <= 0.5 ? 1 : r <= 1 ? 2 : 3
    sum += (10 + 100 * Math.abs(r) ** 3) ** 2 + (b.inWord ? 2500 + (a.inWord ? 10_000 : 0) : 0) + (Math.abs(kind - before) > 1 ? 10_000 : 0)
    before = kind
    from = to
  }
  return sum
}

test('no other way to break a paragraph is better', () => {
  let r = 5
  const random = (n: number) => { r = (r * 1664525 + 1013904223) >>> 0; return Math.floor((r / 2 ** 32) * n) }
  let several = 0
  for (let k = 0; k < 400; k++) {
    const words = Array.from({ length: 2 + random(11) }, (_, i) => (3 + random(25)) * (i && !random(6) ? -1 : 1))
    const points = paragraph(words), first = 50 + random(10), n = points.length - 1
    let best = Infinity
    for (let bits = 0; bits < 2 ** (n - 1); bits++) {
      const ends = [...Array.from({ length: n - 1 }, (_, i) => i + 1).filter(i => bits & (1 << (i - 1))), n]
      best = Math.min(best, cost(points, ends, first, 60))
    }
    const lines = breakLines(points, first, 60, SPACE)!
    expect(cost(points, lines.map(l => l.to), first, 60)).toBeCloseTo(best, 3)
    if (lines.length > 2) several++
  }
  expect(several).toBeGreaterThan(50)
})

test('every line but the last fills the column exactly', () => {
  const points = paragraph(Array.from({ length: 80 }, (_, i) => 8 + (i * 7) % 23))
  const lines = breakLines(points, 90, 100, SPACE)!
  let from = 0
  const width = ({ to, spacing }: Line) => { const a = points[from], b = points[to]; from = to; return b.end - a.start + (b.endSpaces - a.startSpaces) * spacing }
  const all = lines.map(width)
  expect(all[0]).toBeCloseTo(90)
  for (const w of all.slice(1, -1)) expect(w).toBeCloseTo(100)
  expect(all.at(-1)).toBeLessThanOrEqual(100.001)
  expect(lines.some(l => l.spacing < 0)).toBe(true)
})

test('a word wider than the line has no solution', () => {
  expect(breakLines(paragraph([10, 120, 10]), 100, 100, SPACE)).toBe(null)
})
