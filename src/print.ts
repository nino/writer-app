/** Lines, boxes and whole pages as HTML, from the same layout the editor shows:
 * one element per sheet for printing, and the pages of embedded notes. */
import type { Layout } from './layout'
import { boxHTML, getMetrics } from './layout'
import { footHTML } from './footnotes'
import { isStretched, lineBreaks, typesetLines } from './measure'
import { renderLine, escapeHTML } from './render'
import type { Unit } from './units'

/** The hyphen has the style of the word it belongs to. */
const hyphen = (u: Unit, at: number) =>
  `<span class="hyphen ${u.info!.inline.marks.filter(m => m.from < at && m.to >= at).map(m => m.cls).join(' ')}"></span>`

/** A line of a unit, counted from the first unit and from its first line. */
export interface Spot { index: number; line: number }

/** Everything from one spot up to another. `top` says whether it starts at the top of a page. */
export function stretchHTML(units: readonly Unit[], from: Spot, to: Spot, top: boolean): string {
  const m = getMetrics()
  const out: string[] = []
  for (let i = from.index; i < units.length && (i < to.index || (i === to.index && to.line > 0)); i++) {
    const u = units[i]
    // Links are looked up from the note they are in.
    const source = u.source === undefined ? '' : ` data-source="${escapeHTML(u.source)}"`
    if (u.box) {
      if (u.h) out.push(`<div class="box"${source} style="height:${u.h}px"><div class="box-content">${boxHTML(u)}</div></div>`)
      continue
    }
    const start = i === from.index && from.line ? lineBreaks(u)[from.line - 1] : u.prefix.length, first = start === u.prefix.length
    const end = i === to.index ? lineBreaks(u)[to.line - 1] : u.text.length
    const bullet = first && u.prefix.bullet
      ? `<span class="hang bullet" style="width:${m.listIndent}px;margin-left:${-m.listIndent}px">${escapeHTML(u.prefix.bullet)}</span>` : ''
    const rule = u.kind === 'hr' ? ' rule' : ''
    const text = !u.info || !isStretched(u) ? renderLine(u, start, end)
      : typesetLines(u).filter(l => l.from >= start && l.to <= end)
        .map(l => `<span style="word-spacing:${l.spacing}px">${renderLine(u, l.from, l.to)}${l.hyphen ? hyphen(u, l.to) : ''}</span>`).join('<br>')
    const pinned = u.info && isStretched(u) ? ' pinned' : ''
    out.push(`<div class="${u.cls}${top && !out.length ? ' u-top' : ''}${rule}${pinned}"${source} style="padding-left:${u.indent}px;text-indent:${first ? u.first : 0}px">${bullet}${text || (u.kind === 'sep' || u.kind === 'tail' ? '' : '<br>')}</div>`)
  }
  return out.join('')
}

export function renderPages(l: Layout): string {
  const m = getMetrics(), boxes = l.notes.map(n => n.box), end: Spot = { index: l.units.length, line: 0 }
  return Array.from({ length: l.breaks.length + 1 }, (_, i) => {
    const foot = footHTML(i < l.breaks.length ? l.breaks[i].foot : l.endFoot, boxes, m)
    return `<section class="sheet"><div class="typo">${stretchHTML(l.units, l.breaks[i - 1] ?? { index: 0, line: 0 }, l.breaks[i] ?? end, true)}${foot}</div><span class="sheet-foot">${i + 1}</span></section>`
  }).join('')
}
