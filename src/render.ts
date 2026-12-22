/** Lines of text as HTML, with control characters left out. */
import type { Inline } from './markdown'
import type { Unit } from './units'

export const escapeHTML = (s: string) =>
  s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)

/** The stretches of [from, to) that stay visible when nothing is revealed. */
export function visibleRuns(inline: Inline, from: number, to: number): { from: number; to: number }[] {
  const runs: { from: number; to: number }[] = []
  let at = from
  for (const h of inline.hides) {
    if (h.to <= at) continue
    if (h.from >= to) break
    if (h.from > at) runs.push({ from: at, to: h.from })
    at = Math.max(at, h.to)
  }
  if (at < to) runs.push({ from: at, to })
  return runs
}

export function renderInline(text: string, inline: Inline, from: number, to: number): string {
  let out = ''
  for (const run of visibleRuns(inline, from, to)) {
    const cuts = new Set([run.from, run.to])
    for (const m of inline.marks) {
      if (m.from > run.from && m.from < run.to) cuts.add(m.from)
      if (m.to > run.from && m.to < run.to) cuts.add(m.to)
    }
    const at = [...cuts].sort((a, b) => a - b)
    for (let i = 0; i < at.length - 1; i++) {
      const cls = inline.marks.filter(m => m.from <= at[i] && m.to >= at[i + 1]).map(m => m.cls)
      const s = escapeHTML(text.slice(at[i], at[i + 1]))
      out += cls.length ? `<span class="${cls.join(' ')}">${s}</span>` : s
    }
  }
  return out
}

/** The text part of a unit, optionally only a slice of it. Offsets are relative to the unit. */
export function renderLine(u: Unit, from = u.prefix.length, to = u.text.length): string {
  if (u.kind === 'fence' || u.kind === 'hr' || !u.info) return ''
  return renderInline(u.text, u.info.inline, from, to)
}

export const unitStyle = (u: Unit) =>
  (u.indent ? `padding-left:${u.indent}px;` : '') + (u.first ? `text-indent:${u.first}px;` : '')
