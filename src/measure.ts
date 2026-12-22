/** Asks the browser where lines break, by typesetting them on a hidden sheet
 * with the same styles as the page but without any control characters. */
import type { Unit } from './units'
import { renderLine, unitStyle, visibleRuns } from './render'

let sheet: HTMLElement
export const setSheet = (el: HTMLElement) => { sheet = el }

function typeset(u: Unit): HTMLElement {
  const el = document.createElement('div')
  el.className = u.cls
  el.style.cssText = unitStyle(u)
  el.innerHTML = renderLine(u)
  return el
}

/** Fills in `n` for every unit that has not been measured yet, in one browser layout. */
export function measureLines(units: Unit[]) {
  const todo = units.filter(u => u.info && !u.info.n)
  if (todo.length) {
    const els = todo.map(typeset)
    sheet.append(...els)
    const heights = els.map(e => e.getBoundingClientRect().height)
    todo.forEach((u, i) => { u.info!.n = Math.max(1, Math.round((heights[i] - u.padTop) / u.lh)) })
    sheet.replaceChildren()
  }
  for (const u of units) if (u.info) u.n = u.info.n
}

/** Offsets within the unit's source at which its second, third, … typeset lines start. */
export function lineBreaks(u: Unit): number[] {
  const info = u.info
  if (!info || info.n < 2) return []
  if (info.breaks) return info.breaks

  const el = typeset(u)
  sheet.append(el)
  const nodes: { node: globalThis.Text; start: number }[] = []
  let length = 0
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
  while (walker.nextNode()) {
    const node = walker.currentNode as globalThis.Text
    nodes.push({ node, start: length })
    length += node.length
  }
  const top = el.getBoundingClientRect().top + u.padTop
  const range = document.createRange()
  const rectOf = (i: number) => {
    let k = nodes.length - 1
    while (nodes[k].start > i) k--
    const { node, start } = nodes[k]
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
  const right = el.getBoundingClientRect().right
  const spacing: number[] = []

  // Position in the source just after the i-th visible character.
  const runs = visibleRuns(info.inline, u.prefix.length, u.text.length)
  const after = (i: number) => {
    for (const r of runs) {
      if (i < r.to - r.from) return r.from + i + 1
      i -= r.to - r.from
    }
    return u.text.length
  }

  const breaks: number[] = []
  let lo = 0, lineStart = 0
  for (let line = 1; line < info.n; line++) {
    let hi = length
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (lineOf(mid) >= line) hi = mid
      else lo = mid + 1
    }
    if (lo >= length || lo === 0) break
    if (u.justify) {
      const start = all.slice(0, lo).search(/\S\s*$/) // last printing character before the break
      const words = all.slice(lineStart, start + 1)
      const spaces = words.match(/[ \u00a0]/g)?.length ?? 0
      const r = start >= lineStart ? rectOf(start) : null
      spacing.push(r && spaces ? Math.max(0, Math.floor(((right - r.right) / spaces) * 1000) / 1000) : 0)
    }
    lineStart = lo
    breaks.push(after(lo - 1))
  }
  el.remove()
  info.spacing = spacing
  return (info.breaks = breaks)
}

/** The typeset lines of a unit: source offsets and extra word spacing. The last line is never stretched. */
export function typesetLines(u: Unit): { from: number; to: number; spacing: number }[] {
  const at = [u.prefix.length, ...lineBreaks(u), u.text.length]
  return at.slice(0, -1).map((from, i) => ({ from, to: at[i + 1], spacing: (u.justify && u.info?.spacing?.[i]) || 0 }))
}
