/** Draws an embedded note. For the editor it is one object, however many pages it goes on for,
 * so the pages that are out of sight stay empty until they come close. */
import { EditorView, WidgetType } from '@codemirror/view'
import { stretchHTML, type Spot } from './print'
import type { Unit } from './units'
import type { Metrics } from './settings'

/** What stands on one page. The gap to the next page follows, if there is one. */
export interface Sheet { from: Spot; to: Spot; top: boolean; h: number; gap: { h: number; page: number; foot: string } | null }

/** The pages next to the window that are drawn as well, in pixels. */
const CLOSE = 2500
/** Pages that are drawn at once. */
const AT_ONCE = 2

const fillers = new WeakMap<Element, () => void>()
const watchers = new WeakMap<Element, IntersectionObserver>()
/** Calls `fill` once the element comes close to the window. */
function whenClose(view: EditorView, el: Element, fill: () => void) {
  const root = view.scrollDOM
  let w = watchers.get(root)
  if (!w) watchers.set(root, w = new IntersectionObserver(all => {
    for (const e of all) if (e.isIntersecting) { w!.unobserve(e.target); fillers.get(e.target)?.(); fillers.delete(e.target) }
  }, { root, rootMargin: `${CLOSE}px 0px` }))
  fillers.set(el, fill)
  w.observe(el)
}

export class EmbedWidget extends WidgetType {
  readonly height: number
  constructor(readonly name: string, readonly units: readonly Unit[], readonly sheets: readonly Sheet[], readonly m: Metrics) {
    super()
    this.height = sheets.reduce((sum, s) => sum + s.h + (s.gap?.h ?? 0), 0)
  }
  /** Whether a page looks the same as one of another state of the note. */
  private same(s: Sheet, o: EmbedWidget, t?: Sheet) {
    if (!t || JSON.stringify(s) !== JSON.stringify(t)) return false
    for (let i = s.from.index; i <= s.to.index; i++) if (this.units[i] !== o.units[i]) return false
    return true
  }
  eq(o: EmbedWidget) {
    return o.name === this.name && o.m === this.m && o.units.length === this.units.length && o.sheets.length === this.sheets.length
      && this.sheets.every((s, i) => this.same(s, o, o.sheets[i]))
  }
  get estimatedHeight() { return this.height }

  private draw(el: HTMLElement, s: Sheet, now = true) {
    if (now) el.dataset.drawn = ''
    const { gap } = s
    el.innerHTML = `<div class="embed-text" style="height:${s.h}px">${now ? stretchHTML(this.units, s.from, s.to, s.top) : ''}</div>`
      + (gap ? `<div class="gap" style="height:${gap.h}px;margin-left:${-this.m.marginX}px">${gap.foot}<span class="gap-foot">${gap.page}</span><span class="gap-desk"></span></div>` : '')
  }
  /** Draws a page if it is close, and otherwise only leaves room for it and draws the gap. */
  private sheet(view: EditorView, s: Sheet, now: boolean) {
    const el = document.createElement('div')
    this.draw(el, s, now)
    if (!now) whenClose(view, el, () => this.draw(el, s))
    return el
  }
  toDOM(view: EditorView) {
    const el = document.createElement('div')
    el.className = 'embed'
    el.innerHTML = '<span class="ghost-tag"></span>'
    el.firstElementChild!.textContent = this.name
    el.firstElementChild!.setAttribute('title', `“${this.name}” is embedded here. Click to edit the link, or double-click the text to open the file.`)
    el.append(...this.sheets.map((s, i) => this.sheet(view, s, i < AT_ONCE)))
    return el
  }
  updateDOM(el: HTMLElement, view: EditorView, from: this) {
    if (from.name !== this.name || from.m !== this.m) return false
    const old = [...el.children].slice(1) as HTMLElement[]
    this.sheets.forEach((s, i) => {
      const was = old[i]
      if (!was) el.append(this.sheet(view, s, false))
      else if (was.dataset.drawn === undefined || !this.same(s, from, from.sheets[i])) was.replaceWith(this.sheet(view, s, was.dataset.drawn !== undefined))
    })
    for (const o of old.slice(this.sheets.length)) o.remove()
    return true
  }
  ignoreEvent() { return false }
}
