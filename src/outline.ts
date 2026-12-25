/** The outline: the headings of the document in use, in a small window that stays above the others.
 * It is a window of its own in the desktop app, and part of the page in a browser. */
import type { EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import type { Heading, Outline } from '../electron/bridge'
import { layoutField, unitIndexAt, type Layout } from './layout'
import { setTopOfView, topOfView } from './spread'
import { topInside } from './settle'
import { sourceBox } from './sourcebox'
import { pieces } from './render'
import type { Unit } from './units'
import { addIcons } from './icons'
import { desktop } from './files'

const $ = (id: string) => document.getElementById(id)!

// ---- reading it from the document

/** What the headings in one unit say. `at` is an offset in the unit. */
type Found = { text: string; level: number; at: number }[]
const NONE: Found = [], known = new WeakMap<Unit, Found>()
const TAG = /<[^>]*>/g, HEADING = /<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1\s*>/gi
const tidy = (s: string) => s.replace(/\s+/g, ' ').trim()

function headingsIn(u: Unit): Found {
  if (u.kind !== 'h' && (u.box?.type !== 'html' || !/<h[1-6]/i.test(u.text))) return NONE
  let found = known.get(u)
  if (found) return found
  if (u.kind === 'h') {
    // As it is shown on the page, but without footnote numbers and unknown tags.
    const text = pieces(u.info!.inline, u.prefix.length, u.text.length)
      .filter(p => p.text === undefined && !p.marks.some(m => m.cls === 't-tag')).map(p => u.text.slice(p.from, p.to)).join('')
    found = [{ text: tidy(text), level: +/\bu-h(\d)/.exec(u.cls)![1], at: u.prefix.length }]
  } else {
    const parser = new DOMParser()
    found = [...u.text.matchAll(HEADING)].map(m => ({ text: tidy(parser.parseFromString(m[2].replace(TAG, ''), 'text/html').body.textContent!), level: +m[1], at: m.index }))
  }
  known.set(u, found)
  return found
}

export function outlineOf(state: EditorState): Outline {
  const l: Layout = state.field(layoutField), { head } = state.selection.main
  const items: Heading[] = []
  let current = -1, page = 0, under = -1
  l.units.forEach((u, i) => {
    const found = headingsIn(u), start = l.starts[i]
    if (!found.length) return
    // A heading underlined with === can have several lines.
    const more = u.kind === 'h' && under === i - 1 && !/#/.test(u.text.slice(0, u.prefix.length))
    if (u.kind === 'h' && !/#/.test(u.text.slice(0, u.prefix.length))) under = i
    while (l.breaks[page] && (l.breaks[page].index < i || (l.breaks[page].index === i && !l.breaks[page].line))) page++
    for (const { text, level, at } of found) {
      if (more) items[items.length - 1].text += ' ' + text
      else items.push({ text, level, page: page + 1, ...(u.virtual ? { pos: start, inside: i - (unitIndexAt(l, start) - l.units[unitIndexAt(l, start)].embeds!) } : { pos: start + at }) })
      if (start + (u.kind === 'h' || u.virtual ? 0 : at) <= head) current = items.length - 1
    }
  })
  return { items, current }
}

/** Puts the cursor at a heading, and the heading near the top of the window. The cursor cannot go to
 * those `inside` an embedded note, so then the window only scrolls. */
export function jumpTo(view: EditorView, pos: number, inside?: number) {
  view.plugin(sourceBox)?.close(0)
  pos = Math.min(pos, view.state.doc.length)
  if (inside !== undefined) {
    // Text comes into view, gets measured and may move the rest, so look again until it stays.
    let tries = 0
    const go = () => {
      const line = topInside(view, pos, inside)
      if (line === undefined) return
      if (Math.abs(line - 16 - topOfView(view)) > 0.5) setTopOfView(view, line - 16)
      if (++tries < 6) requestAnimationFrame(go)
    }
    return go()
  }
  view.dispatch({ selection: { anchor: pos }, effects: EditorView.scrollIntoView(pos, { y: 'start', yMargin: 16 }), userEvent: 'select' })
}

// ---- showing it

/** Fills the window. `jump` goes to a heading, and to the text itself unless `stay` is set. Without a position it only does the latter. */
export function setUpOutline(jump: (pos: number | null, stay: boolean, inside?: number) => void) {
  const list = $('outline-list')
  let items: Heading[] = [], shown = '', current = -1
  const mark = (i: number) => {
    list.children[current]?.setAttribute('aria-selected', 'false')
    current = i
    const row = items.length ? list.children[i] : undefined
    list.setAttribute('aria-activedescendant', row?.id ?? '')
    row?.setAttribute('aria-selected', 'true')
    row?.scrollIntoView({ block: 'nearest' })
  }
  const go = (i: number, stay: boolean) => {
    if (!items[i]) return
    mark(i)
    jump(items[i].pos, stay, items[i].inside)
  }
  // The row must not take the focus, or the list would lose it when it is drawn again.
  list.onclick = e => {
    const row = (e.target as Element).closest('[role=option]')
    if (row) go([...list.children].indexOf(row), false)
  }
  list.onkeydown = e => {
    const to = { ArrowDown: Math.min(current + 1, items.length - 1), ArrowUp: Math.max(current - 1, 0), Home: 0, End: items.length - 1 }[e.key]
    if (to !== undefined) go(to, true)
    else if (e.key === 'Enter' && items[current]) go(current, false)
    else if (e.key === 'Enter' || e.key === 'Escape') jump(null, false)
    else return
    e.preventDefault()
  }
  return (o: Outline | null) => {
    items = o?.items ?? []
    // Positions change with every letter typed, the rows do not.
    const look = JSON.stringify([!o, items.map(h => [h.text, h.level, h.page])])
    if (look !== shown) {
      shown = look
      const top = Math.min(...items.map(h => h.level))
      list.replaceChildren(...items.map((h, i) => {
        const row = document.createElement('div'), text = document.createElement('span'), page = document.createElement('span')
        row.id = `heading-${i}`
        row.role = 'option'
        row.ariaSelected = 'false'
        row.style.setProperty('--depth', String(h.level - top))
        row.title = text.textContent = h.text || '(empty)'
        page.textContent = String(h.page)
        page.ariaLabel = `page ${h.page}`
        row.append(text, page)
        return row
      }))
      if (!items.length) list.textContent = o ? 'No headings yet.' : 'No document is open.'
    }
    const next = o?.current ?? -1
    if (next !== current || !list.querySelector('[aria-selected=true]')) mark(next)
  }
}

/** Makes this page the outline window. */
export async function startOutlineWindow() {
  const d = desktop!, root = document.documentElement
  document.title = 'Outline'
  root.classList.add('palette')
  addIcons()
  const show = setUpOutline(d.jump)
  $('outline').hidden = false
  $('outline').append($('grip'))
  $('grip').hidden = false
  $('close-outline').onclick = () => window.close()
  const focused = () => root.classList.toggle('inactive', !document.hasFocus())
  addEventListener('focus', () => { focused(); $('outline-list').focus() })
  addEventListener('blur', focused)
  focused()
  d.onOutline(show)
  d.onCommand(d.relay)
  show(await d.watchOutline())
  d.outlineReady()
}
