import { describe, expect, it } from 'vitest'
import { paginate, type Flow } from '../src/paginate'

const p = (n: number, o: Partial<Flow> = {}): Flow => ({ type: 'lines', n, lh: 10, padTop: 0, h: 0, ...o })
const block = (h: number, o: Partial<Flow> = {}): Flow => ({ type: 'block', n: 0, lh: 0, padTop: 0, h, ...o })
const sep: Flow = { type: 'sep', n: 0, lh: 0, padTop: 0, h: 5 }
const at = (f: Flow[], h = 100) => paginate(f, h).breaks.map(b => [b.index, b.line])

describe('paginate', () => {
  it('leaves a text that fits on one page', () => {
    expect(paginate([p(10)], 100)).toEqual({ breaks: [], endY: 100 })
  })
  it('splits a paragraph between lines', () => {
    expect(at([p(15)])).toEqual([[0, 10]])
    expect(at([p(35)])).toEqual([[0, 10], [0, 20], [0, 30]])
  })
  it('leaves no single line at the top of a page', () => {
    expect(at([p(11)])).toEqual([[0, 9]])
  })
  it('leaves no single line at the bottom of a page', () => {
    expect(at([p(9), p(5)])).toEqual([[1, 0]])
  })
  it('moves a three-line paragraph whole', () => {
    expect(at([p(8), p(3)])).toEqual([[1, 0]])
  })
  it('keeps headings with the text after them', () => {
    const h = p(1, { keepNext: true })
    expect(at([p(8), sep, h, sep, p(4)])).toEqual([[2, 0]])
    expect(at([p(7), h, h, p(4)])).toEqual([[1, 0]])
  })
  it('does not loop when headings alone fill a page', () => {
    expect(at(Array.from({ length: 25 }, () => p(1, { keepNext: true })))).toHaveLength(2)
  })
  it('drops the space above a heading at the top of a page', () => {
    expect(paginate([p(10), p(1, { padTop: 7 })], 100).endY).toBe(10)
  })
  it('never splits a block', () => {
    expect(at([p(5), block(60)])).toEqual([[1, 0]])
    expect(at([block(100), block(100)])).toEqual([[1, 0]])
  })
  it('lets a separator run past the bottom', () => {
    const r = paginate([p(10), sep, p(2)], 100)
    expect(r.breaks).toEqual([{ index: 2, line: 0, y: 105 }])
  })
  it('honours a forced break, but not at the very end', () => {
    expect(at([p(2), block(0, { breakAfter: true }), sep, p(2)])).toEqual([[3, 0]])
    expect(at([p(2), block(0, { breakAfter: true })])).toEqual([])
  })
  describe('with footnotes', () => {
    const at = (all: Record<number, [line: number, n: number][]>) => {
      let id = 0
      return { lh: 8, sep: 4, at: new Map(Object.entries(all).map(([i, v]) => [+i, v.map(([line, n]) => ({ id: ++id, line, n }))])) }
    }
    it('makes room for them', () => {
      // 9 lines would fit without the note, which takes 12.
      expect(paginate([p(5), p(9)], 100, at({ 0: [[1, 1]] }))).toEqual({ breaks: [{ index: 1, line: 3, y: 80, foot: [{ id: 1, from: 0, to: 1 }] }], endY: 60 })
    })
    it('moves a line to the page where its note fits', () => {
      const r = paginate([p(8), p(6)], 100, at({ 1: [[1, 2]] }))
      expect(r.breaks).toEqual([{ index: 1, line: 0, y: 80 }])
      expect(r.endFoot).toEqual([{ id: 1, from: 0, to: 2 }])
    })
    it('continues a long one on the next page', () => {
      const r = paginate([p(6), p(4)], 100, at({ 0: [[5, 10]] }))
      expect(r.breaks).toEqual([{ index: 1, line: 0, y: 60, foot: [{ id: 1, from: 0, to: 4 }] }])
      expect(r.endFoot).toEqual([{ id: 1, from: 4, to: 10 }])
    })
    it('adds pages for the rest after the end', () => {
      const r = paginate([p(8)], 100, at({ 0: [[0, 30]] }))
      const lines = [...r.breaks.flatMap(b => b.foot ?? []), ...r.endFoot!]
      expect(lines.reduce((n, l) => n + l.to - l.from, 0)).toBe(30)
      expect(r.breaks.at(-1)!.index).toBe(1)
    })
    it('takes them along with a heading that moves', () => {
      const r = paginate([p(7), p(1, { keepNext: true }), p(6)], 100, at({ 1: [[0, 1]] }))
      expect(r.breaks).toEqual([{ index: 1, line: 0, y: 70 }])
      expect(r.endFoot).toEqual([{ id: 1, from: 0, to: 1 }])
    })
    it('places every line once, in order, and never above the limit', () => {
      let s = 5
      const rnd = (n: number) => { s = (s * 1664525 + 1013904223) >>> 0; return Math.floor((s / 2 ** 32) * n) }
      for (let run = 0; run < 3000; run++) {
        const flows = Array.from({ length: 1 + rnd(12) }, () => rnd(5) ? p(1 + rnd(14), { keepNext: !rnd(5) }) : rnd(2) ? block(rnd(100)) : sep)
        const notes: Record<number, [number, number][]> = {}
        let want = 0
        flows.forEach((f, i) => { if (f.type === 'lines') for (let line = 0; line < f.n; line++) if (!rnd(6)) { const n = 1 + rnd(rnd(8) ? 3 : 30); (notes[i] ??= []).push([line, n]); want += n } })
        const height = 30 + rnd(120), all = at(notes)
        const r = paginate(flows, height, all)
        const pages = [...r.breaks.map(b => ({ y: b.y, foot: b.foot ?? [] })), { y: r.endY, foot: r.endFoot ?? [] }]
        const seen = pages.flatMap(g => g.foot.flatMap(f => Array.from({ length: f.to - f.from }, (_, k) => f.id * 100 + f.from + k)))
        expect(seen).toHaveLength(want)
        expect(seen).toEqual([...seen].sort((a, b) => a - b))
        if (height > 60) for (const g of pages) if (g.foot.length) expect(g.foot.reduce((h, f) => h + (f.to - f.from) * 8, 4)).toBeLessThanOrEqual(height)
      }
    })
  })
  it('survives lines taller than the page', () => {
    expect(at([p(3, { lh: 150 })])).toEqual([[0, 1], [0, 2]])
  })
})
