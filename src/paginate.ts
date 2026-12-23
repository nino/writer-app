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

/** A footnote and the line of a flow that refers to it. */
export interface Note { id: number; line: number; /** Its number of lines. */ n: number }
/** The lines of a footnote that stand on one page. */
export interface Part { id: number; from: number; to: number }
export interface Notes {
  /** By index of the flow, in order. */
  at: ReadonlyMap<number, readonly Note[]>
  lh: number
  /** Space between the text and the first note. */
  sep: number
}

export interface PageBreak {
  /** The break falls before line `line` of flow `index`. After the last flow, only footnotes follow. */
  index: number
  line: number
  /** How far down the finished page got. May pass the content height by part of a separator. */
  y: number
  /** The footnotes of the finished page. */
  foot?: Part[]
}

export interface Pagination {
  breaks: PageBreak[]
  /** Where the text ends on the last page. */
  endY: number
  endFoot?: Part[]
}

const MIN_LINES = 2 // widows and orphans

export function paginate(flows: readonly Flow[], height: number, notes?: Notes): Pagination {
  const breaks: PageBreak[] = []
  let y = 0
  let forced = false
  // Start of the run of headings directly before the current flow, if there is one.
  let keep = -1, keepY = 0
  let i = 0

  // Footnotes: those on this page, their height, and those that still have to be placed.
  let parts: Part[] = [], foot = 0, queue: { id: number; from: number; n: number }[] = []
  let kept = { parts, foot, queue }
  const place = (end: number) => {
    while (queue.length) {
      const { id, from, n } = queue[0], { lh, sep } = notes!
      const gap = foot ? 0 : sep
      let take = Math.min(n - from, Math.floor((height - end - foot - gap) / lh))
      if (take <= 0) {
        if (end || foot) return
        take = 1 // a page too short for anything else
      }
      foot += gap + take * lh
      parts.push({ id, from, to: from + take })
      queue = from + take < n ? [{ id, from: from + take, n }, ...queue.slice(1)] : queue.slice(1)
      if (from + take < n) return
    }
  }
  /** How many of the next `room` lines fit together with their notes. A long note may continue on the next page. */
  const fitting = (all: readonly Note[], f: Flow, line: number, room: number, top: number) => {
    if (queue.length) return room
    let sum = foot
    for (let k = 0; k < room; k++) {
      for (const { line: at, n } of all) if (at === line + k) sum += (sum ? 0 : notes!.sep) + (n * notes!.lh > height / 3 ? MIN_LINES : n) * notes!.lh
      if (top + (k + 1) * f.lh + sum > height) return k
    }
    return room
  }

  const breakAt = (index: number, line: number, at: number, reserve = height / 4) => {
    breaks.push(parts.length ? { index, line, y: at, foot: parts } : { index, line, y: at })
    y = 0
    keep = -1
    forced = false
    parts = []
    foot = 0
    // The rest of a long note leaves some room for text.
    place(reserve)
  }
  const goBack = () => {
    i = keep
    ;({ parts, foot, queue } = kept)
    breakAt(i, 0, keepY)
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
    let before = { parts: parts.slice(), foot, queue }
    if (f.type === 'block') {
      if ((y > 0 || foot > 0) && y + f.h + foot > height) {
        if (keep >= 0 && keepY > 0) { goBack(); continue }
        breakAt(i, 0, y)
        continue
      }
      y += f.h
    } else {
      let line = 0
      let restart = false
      const mine = notes?.at.get(i)
      const put = (n: number) => {
        if (!mine) return
        for (const { id, line: at, n: lines } of mine) if (at >= line && at < line + n) queue = [...queue, { id, from: 0, n: lines }]
        place(y)
      }
      while (line < f.n) {
        const pad = line === 0 && y > 0 ? f.padTop : 0
        const left = f.n - line
        let room = Math.max(0, Math.floor((height - foot - y - pad) / f.lh))
        if (mine) room = fitting(mine, f, line, Math.min(room, left), y + pad)
        if (left <= room) { y += pad + left * f.lh; put(left); break }
        let take = room
        if (left - take < MIN_LINES) take = left - MIN_LINES
        if (line === 0 && take < MIN_LINES) take = 0
        if (take <= 0) {
          if (y > 0 || foot > 0) {
            if (line === 0 && keep >= 0 && keepY > 0) {
              goBack()
              restart = true
              break
            }
            breakAt(i, line, y)
            if (line === 0) { start = 0; before = { parts: parts.slice(), foot, queue } }
            continue
          }
          take = Math.max(1, Math.min(room, left)) // a page too short for the rules
        }
        y += pad + take * f.lh
        put(take)
        line += take
        if (line < f.n) {
          breakAt(i, line, y)
          start = 0 // what is already on the last page stays there
        }
      }
      if (restart) continue
    }

    if (f.keepNext) {
      if (keep < 0) { keep = i; keepY = start; kept = before }
    } else keep = -1
    if (f.breakAfter) forced = true
    i++
  }
  while (queue.length) breakAt(flows.length, 0, y, 0)
  return parts.length ? { breaks, endY: y, endFoot: parts } : { breaks, endY: y }
}
