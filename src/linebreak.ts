/** Knuth–Plass line breaking: of all ways to break a paragraph into justified
 * lines, finds the one whose word spaces differ least from their natural width
 * over the paragraph as a whole. Pure arithmetic: no DOM and no editor types here.
 *
 * D. E. Knuth and M. F. Plass, “Breaking paragraphs into lines”, 1981. The
 * weights are those of plain TeX. Hyphens are added in `justify.ts`. */

/** A place where a line may end. The first one is the start of the text, the last one its end. */
export interface Point {
  /** Width of the text up to here, without the space that disappears at a break. */
  end: number
  /** Width of the text up to where the next line would start. */
  start: number
  /** How many spaces those two widths contain. */
  endSpaces: number
  startSpaces: number
  /** After a hyphen, dash or slash inside a word, which is less desirable. */
  inWord: boolean
}

export interface Line {
  /** Index of the point where the line ends. */
  to: number
  /** Width to add to every space, negative to shrink it. */
  spacing: number
}

const LINE_PENALTY = 10
const IN_WORD_PENALTY = 50
const TWICE_IN_WORD = 10_000
/** For a tight line next to a loose one. */
const CONTRAST = 10_000
const CLASSES = 4

/** Returns null if some part between two points is wider than a line. */
export function breakLines(points: readonly Point[], firstWidth: number, width: number, space: number): Line[] | null {
  const stretch = space / 2, shrink = space / 3
  const n = points.length, last = n - 1
  // The best way to reach each point, separately for how tight the line ending there is.
  const total = new Float64Array(n * CLASSES).fill(Infinity)
  const from = new Int32Array(n * CLASSES).fill(-1)
  const extra = new Float64Array(n * CLASSES)
  total[1] = 0 // the start counts as a line of normal tightness

  for (let j = 1; j < n; j++) {
    const b = points[j]
    for (let i = j - 1; i >= 0; i--) {
      const a = points[i]
      const slack = (i ? width : firstWidth) - (b.end - a.start)
      const spaces = b.endSpaces - a.startSpaces
      // Lines that start even earlier are longer still.
      if (slack < -spaces * shrink - 1e-6) break
      // The last line keeps its natural spaces, unless they have to shrink.
      const add = j === last ? Math.min(0, slack) : slack
      const ratio = add < 0 ? add / (spaces * shrink) : add / (Math.max(1, spaces) * stretch)
      const tightness = ratio < -0.5 ? 0 : ratio <= 0.5 ? 1 : ratio <= 1 ? 2 : 3
      let cost = (LINE_PENALTY + 100 * Math.abs(ratio) ** 3) ** 2
      if (b.inWord) cost += IN_WORD_PENALTY ** 2 + (a.inWord ? TWICE_IN_WORD : 0)
      for (let k = 0; k < CLASSES; k++) {
        const sum = total[i * CLASSES + k] + cost + (Math.abs(k - tightness) > 1 ? CONTRAST : 0)
        const at = j * CLASSES + tightness
        if (sum < total[at]) {
          total[at] = sum
          from[at] = i * CLASSES + k
          extra[at] = spaces ? add / spaces : 0
        }
      }
    }
  }

  let at = last * CLASSES
  for (let k = 1; k < CLASSES; k++) if (total[last * CLASSES + k] < total[at]) at = last * CLASSES + k
  if (total[at] === Infinity) return null
  const lines: Line[] = []
  for (; at >= CLASSES; at = from[at]) lines.push({ to: Math.floor(at / CLASSES), spacing: extra[at] })
  return lines.reverse()
}
