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
  it('survives lines taller than the page', () => {
    expect(at([p(3, { lh: 150 })])).toEqual([[0, 1], [0, 2]])
  })
})
