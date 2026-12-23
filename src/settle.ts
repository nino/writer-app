/** Measures, a little at a time, what the layout has only estimated so far:
 * what is on screen first, and from there outwards. */
import type { EditorState } from '@codemirror/state'
import { EditorView, ViewPlugin, type ViewUpdate } from '@codemirror/view'
import { layoutField, measured, setSeen, unitIndexAt, outward, isMeasured, cost, getMetrics, type Layout } from './layout'
import { measureLines, measureBreaks } from './measure'
import { renderBoxes } from './boxes'
import { needsBreaks } from './footnotes'
import type { Unit } from './units'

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
  shown = performance.now()
  constructor(readonly view: EditorView) { this.queue() }
  update(u: ViewUpdate) {
    setSeen(u.view.viewport)
    this.queue()
  }
  queue() {
    const l = this.view.state.field(layoutField)
    if (this.queued || (!l.pending && !l.loose)) return
    this.queued = true
    later(() => { this.queued = false; if (!this.gone) this.work() })
  }
  /** Whether anything in view is only estimated. */
  onScreen(l: Layout) {
    const { from, to } = this.view.viewport
    if (l.pending) for (let i = unitIndexAt(l, from); i < l.units.length && l.starts[i] <= to; i++) if (!l.units[i].ready) return true
    return false
  }
  work() {
    const { view } = this
    const l = view.state.field(layoutField)
    const { from, to } = view.viewport
    const near = unitIndexAt(l, (from + to) >> 1)
    const urgent = this.onScreen(l)
    const end = performance.now() + SLICE
    let left = true
    while (left && performance.now() < end) {
      const { units, breaks } = next(l, near, 60)
      measure(units)
      measureBreaks(breaks)
      left = units.length + breaks.length > 0
    }
    if (left && !urgent && performance.now() - this.shown < SHOW) return this.queue()
    view.dispatch({ effects: measured.of(null) })
    this.shown = performance.now()
  }
  destroy() { this.gone = true }
})
