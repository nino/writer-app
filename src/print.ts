/** Builds one element per sheet from the same layout the editor shows. */
import type { Layout } from './layout'
import { boxHTML, getMetrics } from './layout'
import { footHTML } from './footnotes'
import { isStretched, lineBreaks, typesetLines } from './measure'
import { renderLine, escapeHTML } from './render'
import type { Unit } from './units'

/** The hyphen has the style of the word it belongs to. */
const hyphen = (u: Unit, at: number) =>
  `<span class="hyphen ${u.info!.inline.marks.filter(m => m.from < at && m.to >= at).map(m => m.cls).join(' ')}"></span>`

export function renderPages(l: Layout): string {
  const m = getMetrics()
  const pages: string[][] = [[]]
  let next = 0
  const line = (u: Unit, from: number, to: number, first: boolean) => {
    const top = pages[pages.length - 1].length === 0 ? ' u-top' : ''
    const bullet = first && u.prefix.bullet
      ? `<span class="hang bullet" style="width:${m.listIndent}px;margin-left:${-m.listIndent}px">${escapeHTML(u.prefix.bullet)}</span>` : ''
    const rule = u.kind === 'hr' ? ' rule' : ''
    const text = !u.info || !isStretched(u) ? renderLine(u, from, to)
      : typesetLines(u).filter(l => l.from >= from && l.to <= to)
        .map(l => `<span style="word-spacing:${l.spacing}px">${renderLine(u, l.from, l.to)}${l.hyphen ? hyphen(u, l.to) : ''}</span>`).join('<br>')
    const pinned = u.info && isStretched(u) ? ' pinned' : ''
    return `<div class="${u.cls}${top}${rule}${pinned}" style="padding-left:${u.indent}px;text-indent:${first ? u.first : 0}px">${bullet}${text || (u.kind === 'sep' || u.kind === 'tail' ? '' : '<br>')}</div>`
  }
  l.units.forEach((u, i) => {
    if (l.breaks[next]?.index === i && l.breaks[next].line === 0) { pages.push([]); next++ }
    const page = () => pages[pages.length - 1]
    if (u.box) {
      if (u.h) page().push(`<div class="box" style="height:${u.h}px"><div class="box-content">${boxHTML(u)}</div></div>`)
      return
    }
    let from = u.prefix.length, first = true
    while (l.breaks[next]?.index === i) {
      const to = lineBreaks(u)[l.breaks[next].line - 1]
      page().push(line(u, from, to, first))
      pages.push([])
      next++
      from = to
      first = false
    }
    page().push(line(u, from, u.text.length, first))
  })
  // The rest of a long footnote can need pages of its own.
  while (next++ < l.breaks.length) pages.push([])
  const boxes = l.notes.map(n => n.box)
  const foot = (i: number) => footHTML(i < l.breaks.length ? l.breaks[i].foot : l.endFoot, boxes, m)
  return pages.map((p, i) => `<section class="sheet"><div class="typo">${p.join('')}${foot(i)}</div><span class="sheet-foot">${i + 1}</span></section>`).join('')
}
