/** Measures, a little at a time, what the layout has only estimated so far:
 * what is on screen first, and from there outwards. */
import type { EditorState } from '@codemirror/state'
import { EditorView, ViewPlugin, type ViewUpdate } from '@codemirror/view'
import { depths, layoutField, measured, setSeen, unitIndexAt, outward, isMeasured, cost, getMetrics, type Layout } from './layout'
import { setTopOfView, topOfView } from './spread'
import { measureLines, measureBreaks } from './measure'
import { renderBoxes } from './boxes'
import { needsBreaks } from './footnotes'
import type { Unit } from './units'

/** Where the top of the window is inside an embedded note: which of its lines is there, and how far that one is above the top. */
export function insideEmbed(view: EditorView): { embed: number; line: number; above: number } | null {
  const l = view.state.field(layoutField)
  if (!l.units.some(u => u.embeds)) return null
  const top = topOfView(view), block = view.lineBlockAtHeight(top * view.scaleY), embed = unitIndexAt(l, block.from)
  if (!l.units[embed].embeds) return null
  const all = depths(l, embed), down = top - (block.bottom / view.scaleY - all.at(-1)!)
  if (down < 0) return null
  const line = Math.max(0, all.findLastIndex(d => d <= down))
  return { embed, line, above: down - all[line] }
}

/** The distance of a line inside the embedded note at `pos` from the top of the text, or undefined if there is no such line. */
export function topInside(view: EditorView, pos: number, line: number): number | undefined {
  const l = view.state.field(layoutField), all = depths(l, unitIndexAt(l, pos))
  return all[line] === undefined ? undefined : view.lineBlockAt(pos).bottom / view.scaleY - all.at(-1)! + all[line]
}

/** The page at the top of the window, if that is inside an embedded note. */
export function pageInEmbed(view: EditorView): number | null {
  const at = insideEmbed(view)
  if (!at) return null
  const l = view.state.field(layoutField), i = at.embed - l.units[at.embed].embeds! + at.line
  return 1 + l.breaks.filter(b => b.index < i || (b.index === i && b.line * l.units[i].lh <= at.above)).length
}

/** Runs an update that may change heights. An embedded note is one object for the editor, so it does
 * not notice when something moves in there, and this keeps the text in its place. */
export function keepingPlace(view: EditorView, update: () => void) {
  const was = insideEmbed(view), before = view.state.field(layoutField)
  update()
  const l = view.state.field(layoutField)
  if (!was || l === before) return
  const embed = unitIndexAt(l, before.starts[was.embed])
  // With other lines than before, there is nothing to go by.
  if (l.units[embed].embeds !== before.units[was.embed].embeds) return
  // The editor has made up for changes further up, but not for a gap between pages right in front of the note.
  const top = topInside(view, l.starts[embed], was.line)! + was.above
  if (Math.abs(top - topOfView(view)) > 0.5) setTopOfView(view, top)
}

/** Longest time in ms to keep the browser from doing anything else. */
const SLICE = 7
/** Time in ms between two updates of the pages. */
const SHOW = 200

function measure(units: Unit[]) {
  measureLines(units)
  renderBoxes(units.filter(u => u.box), getMetrics())
}

/** The next things to measure, up to a certain cost. */
function next(l: Layout, near: number, most: number): { units: Unit[]; breaks: Unit[] } {
  const units: Unit[] = [], breaks: Unit[] = []
  let sum = 0
  if (l.pending) outward(0, l.units.length, near, i => {
    const u = l.units[i]
    if (u.ready || isMeasured(u)) return
    units.push(u)
    return (sum += cost(u)) < most
  })
  // While heights are still missing, the breaks are going to move anyway.
  if (!l.pending && l.loose) for (const b of l.breaks) {
    const u = l.units[b.index]
    if (!b.line || u.info!.breaks) continue
    breaks.push(u)
    if ((sum += 3 * cost(u)) >= most) break
  }
  if (!l.pending && l.loose) for (const { ref } of l.notes) {
    if (sum >= most) break
    const u = l.units[ref]
    if (!needsBreaks(u)) continue
    breaks.push(u)
    sum += 3 * cost(u)
  }
  return { units, breaks }
}

/** Measures everything that is left, for when the exact pages are needed right now. */
export function settled(state: EditorState): EditorState {
  for (let l; (l = state.field(layoutField)).pending || l.loose;) {
    const { units, breaks } = next(l, 0, Infinity)
    measure(units)
    measureBreaks(breaks)
    state = state.update({ effects: measured.of(null) }).state
  }
  return state
}
export function settleNow(view: EditorView) {
  const { state } = view
  // Afterwards everything is in the caches, so that this one update completes the layout.
  if (settled(state) !== state) view.dispatch({ effects: measured.of(null) })
}

declare const scheduler: { postTask(f: () => void): Promise<void> } | undefined
/** Lets the browser deal with input first, which goes before posted tasks. The priority is left at
 * normal, because Chromium holds back tasks marked as background for 250 ms while pictures load. */
const later = (f: () => void) => {
  if (typeof scheduler !== 'undefined') scheduler.postTask(f)
  else setTimeout(f)
}

export const settler = ViewPlugin.fromClass(class {
  queued = false
  gone = false
  /** How many lines of an embedded note are above the window. */
  inside = 0
  shown = performance.now()
  constructor(readonly view: EditorView) { this.queue() }
  update(u: ViewUpdate) {
    setSeen(u.view.viewport, this.inside)
    this.queue()
  }
  queue() {
    const l = this.view.state.field(layoutField)
    if (this.queued || (!l.pending && !l.loose)) return
    this.queued = true
    later(() => { this.queued = false; if (!this.gone) this.work() })
  }
  /** Whether anything in view is only estimated. */
  onScreen(l: Layout, near: number) {
    const { from, to } = this.view.viewport
    // Of an embedded note, about as much as fits in a window.
    if (l.pending && l.units[near].virtual) return l.units.slice(near, near + 60).some(u => !u.ready)
    if (l.pending) for (let i = unitIndexAt(l, from); i < l.units.length && l.starts[i] <= to; i++) if (!l.units[i].ready) return true
    return false
  }
  work() {
    const { view } = this
    const l = view.state.field(layoutField)
    const { from, to } = view.viewport
    const inside = insideEmbed(view)
    this.inside = inside?.line ?? 0
    setSeen(view.viewport, this.inside)
    const near = inside ? inside.embed - l.units[inside.embed].embeds! + inside.line : unitIndexAt(l, (from + to) >> 1)
    const urgent = this.onScreen(l, near)
    const end = performance.now() + SLICE
    let left = true
    while (left && performance.now() < end) {
      const { units, breaks } = next(l, near, 60)
      measure(units)
      measureBreaks(breaks)
      left = units.length + breaks.length > 0
    }
    if (left && !urgent && performance.now() - this.shown < SHOW) return this.queue()
    keepingPlace(view, () => view.dispatch({ effects: measured.of(null) }))
    this.shown = performance.now()
  }
  destroy() { this.gone = true }
})
