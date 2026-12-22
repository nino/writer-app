/** Page breaking. Pure arithmetic: no DOM and no editor types in here. */

export interface Flow {
  /** 'lines' may split between lines, 'block' never splits, 'sep' is the space between paragraphs. */
  type: 'lines' | 'block' | 'sep'
  /** Number of lines, for type 'lines'. */
  n: number
  lh: number
  /** Space above, dropped at the top of a page. */
  padTop: number
  /** Height, for types 'block' and 'sep'. */
  h: number
  /** Must stay on the same page as what follows (headings). */
  keepNext?: boolean
  /** Forces what follows onto a new page. */
  breakAfter?: boolean
}

export interface PageBreak {
  /** The break falls before line `line` of flow `index`. */
  index: number
  line: number
  /** How far down the finished page got. May pass the content height by part of a separator. */
  y: number
}

export interface Pagination {
  breaks: PageBreak[]
  /** Where the text ends on the last page. */
  endY: number
}

const MIN_LINES = 2 // widows and orphans

export function paginate(flows: readonly Flow[], height: number): Pagination {
  const breaks: PageBreak[] = []
  let y = 0
  let forced = false
  // Start of the run of headings directly before the current flow, if there is one.
  let keep = -1, keepY = 0
  let i = 0

  const breakAt = (index: number, line: number, at: number) => {
    breaks.push({ index, line, y: at })
    y = 0
    keep = -1
    forced = false
  }

  while (i < flows.length) {
    const f = flows[i]
    if (f.type === 'sep') {
      y += f.h
      i++
      continue
    }
    if (forced) breakAt(i, 0, y)

    let start = y
    if (f.type === 'block') {
      if (y > 0 && y + f.h > height) {
        if (keep >= 0 && keepY > 0) { i = keep; breakAt(i, 0, keepY); continue }
        breakAt(i, 0, y)
        start = 0
      }
      y += f.h
    } else {
      let line = 0
      let restart = false
      while (line < f.n) {
        const pad = line === 0 && y > 0 ? f.padTop : 0
        const left = f.n - line
        const room = Math.max(0, Math.floor((height - y - pad) / f.lh))
        if (left <= room) { y += pad + left * f.lh; break }
        let take = room
        if (left - take < MIN_LINES) take = left - MIN_LINES
        if (line === 0 && take < MIN_LINES) take = 0
        if (take <= 0) {
          if (y > 0) {
            if (line === 0 && keep >= 0 && keepY > 0) {
              i = keep
              breakAt(i, 0, keepY)
              restart = true
              break
            }
            breakAt(i, line, y)
            if (line === 0) start = 0
            continue
          }
          take = Math.max(1, Math.min(room, left)) // a page too short for the rules
        }
        y += pad + take * f.lh
        line += take
        if (line < f.n) breakAt(i, line, y)
      }
      if (restart) continue
    }

    if (f.keepNext) {
      if (keep < 0) { keep = i; keepY = start }
    } else keep = -1
    if (f.breakAfter) forced = true
    i++
  }
  return { breaks, endY: y }
}
