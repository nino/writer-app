/** Lines of text as HTML, with control characters left out. */
import type { Inline, Mark } from './markdown'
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

/** Elements for text between raw tags, where classes are not allowed. */
const RAW_TAGS: Record<string, string> = { 't-em': 'em', 't-strong': 'strong', 't-del': 'del', 't-code': 'code', 't-link': 'a' }

/** With `raw`, HTML tags that have no style of their own here are passed through as tags. */
export function renderInline(text: string, inline: Inline, from: number, to: number, raw = false): string {
  const { marks } = inline
  if (!marks.length && !inline.hides.length) return escapeHTML(text.slice(from, to))
  const cuts = [...new Set(marks.flatMap(m => [m.from, m.to]))].sort((a, b) => a - b)
  // Marks sorted by start, and the ones around the current position.
  const queue = [...marks].sort((a, b) => a.from - b.from)
  let active: Mark[] = []
  let q = 0, c = 0, out = ''
  for (const run of visibleRuns(inline, from, to)) {
    let at = run.from
    while (at < run.to) {
      while (c < cuts.length && cuts[c] <= at) c++
      const end = Math.min(run.to, cuts[c] ?? run.to)
      while (q < queue.length && queue[q].from <= at) active.push(queue[q++])
      active = active.filter(m => m.to > at)
      const part = text.slice(at, end)
      if (raw && active.some(m => m.cls === 't-tag')) out += part
      else {
        const s = escapeHTML(part)
        if (raw) out += active.reduceRight((t, m) => {
          const tag = RAW_TAGS[m.cls]
          return tag ? `<${tag}${m.href ? ` href="${escapeHTML(m.href)}"` : ''}>${t}</${tag}>` : t
        }, s.replace(/\n/g, '<br>'))
        else out += active.length ? `<span class="${active.map(m => m.cls).join(' ')}">${s}</span>` : s
      }
      at = end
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
