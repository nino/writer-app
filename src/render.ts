/** Lines of text as HTML, with control characters left out. */
import type { Inline, Mark } from './markdown'
import type { Unit } from './units'
import { readWiki } from './wiki'
import { isBroken } from './vault'

export const escapeHTML = (s: string) =>
  s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)

export interface Run { from: number; to: number; /** Shown instead of the source, for footnote numbers. */ text?: string }
export const runLength = (r: Run) => r.text?.length ?? r.to - r.from
/** The stretches of [from, to) that stay visible when nothing is revealed. */
export function visibleRuns(inline: Inline, from: number, to: number): Run[] {
  const runs: Run[] = []
  let at = from
  for (const h of inline.hides) {
    if (h.to <= at) continue
    if (h.from >= to) break
    if (h.from > at) runs.push({ from: at, to: h.from })
    if (h.text !== undefined && h.from >= at) runs.push({ from: h.from, to: h.to, text: h.text })
    at = Math.max(at, h.to)
  }
  if (at < to) runs.push({ from: at, to })
  return runs
}

export type Piece = Run & { marks: Mark[] }
/** Cuts the visible text into pieces with the same inline styles throughout. */
export function pieces(inline: Inline, from: number, to: number): Piece[] {
  const { marks } = inline
  if (!marks.length && !inline.hides.length) return from < to ? [{ from, to, marks }] : []
  const cuts = [...new Set(marks.flatMap(m => [m.from, m.to]))].sort((a, b) => a - b)
  // Marks sorted by start, and the ones around the current position.
  const queue = [...marks].sort((a, b) => a.from - b.from)
  let active: Mark[] = []
  let q = 0, c = 0
  const out: Piece[] = []
  for (const run of visibleRuns(inline, from, to)) {
    let at = run.from
    while (at < run.to) {
      while (c < cuts.length && cuts[c] <= at) c++
      const end = run.text !== undefined ? run.to : Math.min(run.to, cuts[c] ?? run.to)
      // A new array each time, as the pieces keep theirs.
      active = active.filter(m => m.to > at)
      for (; q < queue.length && queue[q].from <= at; q++) if (queue[q].to > at) active.push(queue[q])
      out.push({ from: at, to: end, marks: active, text: run.text })
      at = end
    }
  }
  return out
}

/** Elements for text between raw tags, where classes are not allowed. */
const RAW_TAGS: Record<string, string> = { 't-em': 'em', 't-strong': 'strong', 't-del': 'del', 't-code': 'code', 't-link': 'a', 't-wiki': 'a' }

/** The attributes of a link to a file, which clicks are looked up by. */
export const wikiAttrs = (wiki: string, source?: string) => ({ class: isBroken(readWiki(wiki)!, source) ? 't-wiki broken' : 't-wiki', 'data-wiki': wiki })

/** With `raw`, HTML tags that have no style of their own here are passed through as tags. `source` is the embedded note the text comes from. */
export function renderInline(text: string, inline: Inline, from: number, to: number, raw = false, source?: string): string {
  let out = ''
  for (const p of pieces(inline, from, to)) {
    const part = p.text ?? text.slice(p.from, p.to)
    if (raw && p.marks.some(m => m.cls === 't-tag')) { out += part; continue }
    const s = escapeHTML(part)
    if (raw) out += p.marks.reduceRight((t, m) => {
      const tag = RAW_TAGS[m.cls]
      return tag ? `<${tag}${m.href ? ` href="${escapeHTML(m.href)}"` : ''}${m.wiki ? ` data-wiki="${escapeHTML(m.wiki)}"` : ''}>${t}</${tag}>` : t
    }, s.replace(/\n/g, '<br>'))
    else if (p.marks.length) {
      const wiki = p.marks.find(m => m.wiki)?.wiki, link = wiki && wikiAttrs(wiki, source)
      out += `<span class="${p.marks.map(m => m.cls).join(' ')}${link && link.class !== 't-wiki' ? ' broken' : ''}"${link ? ` data-wiki="${escapeHTML(wiki!)}"` : ''}>${s}</span>`
    } else out += s
  }
  return out
}

/** The text part of a unit, optionally only a slice of it. Offsets are relative to the unit. */
export function renderLine(u: Unit, from = u.prefix.length, to = u.text.length): string {
  if (u.kind === 'fence' || u.kind === 'hr' || !u.info) return ''
  return renderInline(u.text, u.info.inline, from, to, false, u.source)
}

export const unitStyle = (u: Unit) =>
  (u.indent ? `padding-left:${u.indent}px;` : '') + (u.first ? `text-indent:${u.first}px;` : '')
