/** Shows several pages next to each other.
 *
 * The browser does the drawing: the scroller becomes a multi-column box whose columns are as high
 * as a page and wrap into rows. The text stays one long strip for the editor, which cannot deal
 * with columns. So while its own code runs, it sees positions as if the pages were still below
 * each other (here: the strip). All other code sees real positions on the screen. */
import { EditorView } from '@codemirror/view'
import { getMetrics, heights, layoutField, unitIndexAt } from './layout'

/** Space between two pages in a row, and above the first row, as in the stylesheet. */
const BETWEEN = 28, ABOVE = 24
/** Room to the left and right of a row that has to be there at least. */
const ASIDE = 12

export const canSpread = CSS.supports('column-wrap: wrap')

interface Spread { view: EditorView; columns: number; pages: number; left: number; sheets: HTMLElement }
let spread: Spread | null = null
/** How many calls into the editor are being made. */
let inside = 0

const high = () => { const m = getMetrics(); return m.pageH + m.desk }
const wide = () => getMetrics().pageW + BETWEEN
/** Heights below are in pixels of the page and start at the top of the first sheet. */
const toStrip = (h: number) => spread ? h + Math.max(0, Math.floor(h / high())) * (spread.columns - 1) * high() : h
const toRows = (h: number) => {
  if (!spread) return h
  const page = Math.max(0, Math.floor(h / high()))
  return h - (page - Math.floor(page / spread.columns)) * high()
}

/** Runs editor code that has to work in the strip. */
export function inStrip<T>(f: () => T): T {
  inside++
  try { return f() } finally { inside-- }
}
/** Runs code called by the editor that needs real positions. */
export function onScreen<T>(f: () => T): T {
  const was = inside
  inside = 0
  try { return f() } finally { inside = was }
}

// ---- positions

const { getClientRects, getBoundingClientRect } = Element.prototype
const ranges = { getClientRects: Range.prototype.getClientRects, getBoundingClientRect: Range.prototype.getBoundingClientRect }
const scrollTop = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop')!

/** The top left corner of the first sheet on the screen, and the distances from page to page. */
function grid({ view, left }: Spread) {
  const s = view.scrollDOM, r = getBoundingClientRect.call(s), z = r.height / s.offsetHeight
  return { z, x: r.left + (left - s.scrollLeft) * z, y: r.top + (ABOVE - scrollTop.get!.call(s)) * z, w: wide() * z, h: high() * z }
}
type Grid = ReturnType<typeof grid>

/** How far something on a page moves when the pages are put below each other. */
function shift(sp: Spread, g: Grid, x: number, y: number) {
  const row = Math.max(0, Math.floor((y - g.y) / g.h)), column = Math.max(0, Math.min(sp.columns - 1, Math.floor((x - g.x) / g.w)))
  const page = Math.min(row * sp.columns + column, Math.max(0, sp.pages - 1))
  return { x: -column * g.w, y: (page - row) * g.h }
}

/** The page that holds all of a range or element, if there is one. */
function pageOf({ view }: Spread, what: Element | Range) {
  const [a, i, b, j] = what instanceof Range ? [what.startContainer, what.startOffset, what.endContainer, what.endOffset] : [what, 0, what, what.childNodes.length]
  const from = view.posAtDOM(a, i), to = view.posAtDOM(b, j), { breakPos } = view.state.field(layoutField)
  const page = breakPos.filter(p => p <= from).length
  // Something empty right at the break can be at the end of one page or at the start of the next.
  return to <= (breakPos[page] ?? Infinity) && (from < to || breakPos[page - 1] !== from) ? page : -1
}

function moved(sp: Spread, g: Grid, what: Element | Range, rects: DOMRectList): DOMRect[] {
  const node = what instanceof Range ? what.startContainer : what
  // Text may run past the edge of its sheet into the next one, but the line itself starts on the right one.
  const line = (node instanceof Element ? node : node.parentElement)?.closest('.cm-line')
  const parts = line && line !== node ? [...getClientRects.call(line)] : null
  let page: number | undefined
  return Array.from(rects, r => {
    let x = r.left
    if (parts) {
      const y = r.top + r.height / 2, on = parts.filter(p => y >= p.top - 1 && y <= p.bottom + 1)
      if (on.length === 1 || parts.length === 1) x = (on[0] ?? parts[0]).left
      // The paragraph goes on at the top of the next page, so only the position in the text tells whose line this is.
      else if (on.length && (page ??= pageOf(sp, what)) >= 0) x = g.x + page % sp.columns * g.w
    }
    // A fraction of a pixel must not put something on the page before.
    const d = shift(sp, g, x + 2 * g.z, r.top + Math.min(1, r.height / 2) + 0.05)
    return new DOMRect(r.left + d.x, r.top + d.y, r.width, r.height)
  })
}
const around = (rects: DOMRect[], none: DOMRect) => {
  if (!rects.length) return none
  const left = Math.min(...rects.map(r => r.left)), top = Math.min(...rects.map(r => r.top))
  return new DOMRect(left, top, Math.max(...rects.map(r => r.right)) - left, Math.max(...rects.map(r => r.bottom)) - top)
}

/** The height of the strip, in pixels of the page. */
function stripHeight(sp: Spread, g: Grid) {
  const r = [...getClientRects.call(sp.view.contentDOM)].at(-1)
  return r ? (r.bottom + shift(sp, g, r.left + 2 * g.z, r.top + 0.05).y - g.y) / g.z : 0
}

const inText = (n: Node) => inside > 0 && !!spread && n !== spread.view.contentDOM && spread.view.contentDOM.contains(n)
function patchDOM(on: boolean) {
  if (!on) {
    Object.assign(Element.prototype, { getClientRects, getBoundingClientRect })
    Object.assign(Range.prototype, ranges)
    return
  }
  Element.prototype.getClientRects = function () {
    const rects = getClientRects.call(this)
    return inText(this) ? moved(spread!, grid(spread!), this, rects) as unknown as DOMRectList : rects
  }
  Element.prototype.getBoundingClientRect = function () {
    if (inside && spread?.view.contentDOM === this) {
      const g = grid(spread)
      return new DOMRect(g.x, g.y, getMetrics().pageW * g.z, stripHeight(spread, g) * g.z)
    }
    if (!inText(this)) return getBoundingClientRect.call(this)
    return around(moved(spread!, grid(spread!), this, getClientRects.call(this)), getBoundingClientRect.call(this))
  }
  Range.prototype.getClientRects = function () {
    const rects = ranges.getClientRects.call(this)
    return inText(this.startContainer) ? moved(spread!, grid(spread!), this, rects) as unknown as DOMRectList : rects
  }
  Range.prototype.getBoundingClientRect = function () {
    if (!inText(this.startContainer)) return ranges.getBoundingClientRect.call(this)
    return around(moved(spread!, grid(spread!), this, ranges.getClientRects.call(this)), ranges.getBoundingClientRect.call(this))
  }
}

// ---- the editor

interface Seen { top: number; bottom: number; left: number; right: number }
/** Parts of the editor that are not in its types. */
interface Insides { measure(flush?: boolean): void; viewState: { pixelViewport: Seen; heightMap: Heights }; docView: { coordsAt(pos: number, side: number): Seen | null } }

/** What the editor knows about heights: a tree of lines, of blocks, and of longer stretches it has not drawn. */
interface Heights {
  length: number; height: number
  left?: Heights; right?: Heights; break?: number
  deco?: { widget?: { estimatedHeight: number } } | null
}

/** The editor guesses the heights of text it has not drawn. In rows, a wrong guess would put all
 * pages after it in the wrong place, and the layout knows better. */
function correct(view: EditorView, map: Heights) {
  const l = view.state.field(layoutField, false)
  if (!l) return map
  const sum = heights(l), z = view.scaleY
  const walk = (n: Heights, from: number) => {
    if (n.left && n.right) {
      walk(n.left, from)
      walk(n.right, from + n.left.length + n.break!)
      n.height = n.left.height + n.right.height
    } else if (n.deco?.widget) n.height = n.deco.widget.estimatedHeight * z
    else {
      const a = unitIndexAt(l, from), b = unitIndexAt(l, from + n.length)
      n.height = (sum[b + 1] - sum[a]) * z
    }
  }
  walk(map, 0)
  return map
}

const METHODS = ['moveVertically', 'moveToLineBoundary', 'moveByChar', 'moveByGroup'] as const

/** Which part of the strip has to be drawn: all pages of the rows in view, as one piece. */
function widen(v: Seen, z: number): Seen {
  if (!spread) return v
  const { marginY } = getMetrics(), top = v.top / z + marginY, bottom = v.bottom / z + marginY
  const more = (spread.columns - 1) * high()
  return { ...v, top: (toStrip(top) - marginY) * z, bottom: (toStrip(bottom) + more - marginY) * z }
}

/** Wraps the methods through which positions go in and out. */
function patchView(view: EditorView) {
  const inner = view as unknown as Insides, proto = EditorView.prototype
  const watched = new WeakSet<object>()
  inner.measure = flush => inStrip(() => {
    const state = inner.viewState
    if (!watched.has(state)) {
      watched.add(state)
      let map = correct(view, state.heightMap)
      Object.defineProperty(state, 'heightMap', { configurable: true, get: () => map, set: (m: Heights) => { map = spread ? correct(view, m) : m } })
      let seen = state.pixelViewport
      Object.defineProperty(state, 'pixelViewport', { configurable: true, get: () => seen, set: (v: Seen) => { seen = widen(v, view.scaleY) } })
    }
    return (proto as unknown as Insides).measure.call(view, flush)
  })
  const back = (c: { x: number; y: number }) => {
    if (inside || !spread) return c
    const d = shift(spread, grid(spread), c.x, c.y)
    return { x: c.x + d.x, y: c.y + d.y }
  }
  view.posAtCoords = ((c: { x: number; y: number }, precise: boolean) => { const at = back(c); return inStrip(() => (proto as any).posAtCoords.call(view, at, precise)) }) as EditorView['posAtCoords']
  view.posAndSideAtCoords = ((c: { x: number; y: number }, precise: boolean) => { const at = back(c); return inStrip(() => (proto as any).posAndSideAtCoords.call(view, at, precise)) }) as EditorView['posAndSideAtCoords']
  view.coordsAtPos = (pos, side) => {
    const r = inStrip(() => proto.coordsAtPos.call(view, pos, side))
    return !r || inside || !spread ? r : onRows(r)
  }
  for (const m of METHODS) (view as any)[m] = (...args: unknown[]) => inStrip(() => (proto as any)[m].apply(view, args))
  const { scrollDOM: s, contentDOM: c } = view
  const strip = (e: HTMLElement, name: string, get: () => number, set?: (v: number) => void) => {
    let p = Object.getPrototypeOf(e)
    while (!Object.hasOwn(p, name)) p = Object.getPrototypeOf(p)
    const real = Object.getOwnPropertyDescriptor(p, name)!
    Object.defineProperty(e, name, {
      configurable: true,
      get: () => inside && spread ? get() : real.get!.call(e),
      set: v => inside && spread && set ? set(v) : real.set?.call(e, v),
    })
  }
  const real = () => scrollTop.get!.call(s) as number
  strip(s, 'scrollTop', () => toStrip(real() - ABOVE) + ABOVE, v => scrollTop.set!.call(s, toRows(v - ABOVE) + ABOVE))
  const { get: scrollHeight } = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollHeight')!
  // Only the distance to the end matters to the editor.
  strip(s, 'scrollHeight', () => s.scrollTop + scrollHeight!.call(s) - real())
  strip(c, 'offsetWidth', () => getMetrics().pageW)
  strip(c, 'clientWidth', () => getMetrics().pageW)
  strip(c, 'offsetHeight', () => stripHeight(spread!, grid(spread!)))
}

function unpatchView(view: EditorView) {
  for (const m of ['measure', 'posAtCoords', 'posAndSideAtCoords', 'coordsAtPos', ...METHODS]) delete (view as any)[m]
  for (const n of ['scrollTop', 'scrollHeight']) delete (view.scrollDOM as any)[n]
  for (const n of ['offsetWidth', 'clientWidth', 'offsetHeight']) delete (view.contentDOM as any)[n]
}

/** Where something in the strip is on the screen. */
function onRows<T extends { left: number; right: number; top: number; bottom: number }>(r: T) {
  const sp = spread!, g = grid(sp)
  const page = Math.max(0, Math.floor((r.top + 0.5 - g.y) / g.h)), row = Math.floor(page / sp.columns)
  const x = (page - row * sp.columns) * g.w, y = (row - page) * g.h
  return { left: r.left + x, right: r.right + x, top: r.top + y, bottom: r.bottom + y }
}

/** The same for a place given by its height in the strip, relative to the screen, and its
 * distance from the left edge of the page, in pixels of the page. Returns pixels of the scroller. */
export function placeInRows(view: EditorView, y: number, left: number): { top: number; left: number } {
  const s = view.scrollDOM, r = s.getBoundingClientRect(), z = view.scaleY
  if (!spread) return { top: (y - r.top) / z + s.scrollTop, left: (view.contentDOM.getBoundingClientRect().left - r.left) / z + s.scrollLeft + left }
  const g = grid(spread), at = onRows({ left: g.x + left * z, right: 0, top: y, bottom: y })
  return { top: (at.top - r.top) / z + s.scrollTop, left: (at.left - r.left) / z + s.scrollLeft }
}

/** The height in the strip that is at the top of the window, from the top of the text, in pixels of the page. */
export const topOfView = (view: EditorView) => toStrip(onScreen(() => view.scrollDOM.scrollTop) - ABOVE) - getMetrics().marginY
/** Puts it there. */
export const setTopOfView = (view: EditorView, h: number) => { onScreen(() => { view.scrollDOM.scrollTop = toRows(h + getMetrics().marginY) + ABOVE }) }

/** The editor's own scrolling looks for the text in the strip, so this does it instead. */
const scrolling = EditorView.scrollHandler.of((view, range, { x, y, xMargin, yMargin }) => {
  if (!spread) return false
  return onScreen(() => {
    // The public method refuses to work while the editor updates.
    const at = inStrip(() => (view as unknown as Insides).docView.coordsAt(range.head, range.assoc || (range.head > range.anchor ? -1 : 1)))
    if (!at) return true
    const c = onRows(at)
    const s = view.scrollDOM, r = s.getBoundingClientRect(), z = view.scaleY
    const by = (from: number, to: number, start: number, end: number, how: string, margin: number) => {
      if (how === 'center') return (from + to) / 2 - (start + end) / 2
      if (how === 'start' || (how === 'nearest' && from < start + margin)) return from - start - margin
      if (how === 'end' || to > end - margin) return to - end + margin
      return 0
    }
    // The same margins as for a single column of pages.
    s.scrollTop += by(c.top, c.bottom, r.top, r.top + s.clientHeight * z, y, yMargin + 32) / z
    s.scrollLeft += by(c.left, c.right, r.left, r.left + s.clientWidth * z, x, xMargin) / z
    return true
  })
})
export const spreading = [scrolling]

/** Lays out the pages in as many columns as fit, or in one if `on` is false. */
export function setSpread(view: EditorView, on: boolean, pages: number) {
  const s = view.scrollDOM, m = getMetrics(), room = s.clientWidth
  const columns = on && canSpread ? Math.max(1, Math.min(pages, Math.floor((room - 2 * ASIDE + BETWEEN) / (m.pageW + BETWEEN)))) : 1
  const total = columns * wide() - BETWEEN, left = Math.floor((room - total) / 2)
  const same = spread ? spread.columns === columns && spread.left === left && spread.pages === pages && spread.sheets.dataset.size === `${m.pageW} ${m.pageH}` : columns === 1
  if (same) return
  const recolumned = (spread?.columns ?? 1) !== columns
  const top = topOfView(view)
  if (columns === 1) {
    spread!.sheets.remove()
    spread = null
    s.classList.remove('spread')
    s.removeAttribute('style')
    unpatchView(view)
    patchDOM(false)
  } else {
    if (!spread) {
      const sheets = document.createElement('div')
      sheets.className = 'sheets'
      s.append(sheets)
      patchDOM(true)
      patchView(view)
      s.classList.add('spread')
      spread = { view, columns, pages: 0, left, sheets }
    }
    const { sheets } = spread
    spread = { view, columns, pages, left, sheets }
    sheets.dataset.size = `${m.pageW} ${m.pageH}`
    while (sheets.childElementCount > pages) sheets.lastChild!.remove()
    while (sheets.childElementCount < pages) sheets.append(document.createElement('div'))
    s.style.cssText = `--columns:${columns};--left:${left}px;--right:${room - total - left}px;--high:${high()}px`
  }
  if (recolumned) {
    setTopOfView(view, top)
    view.requestMeasure()
  }
}
