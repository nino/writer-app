/** Keeps the editor informed of the scale of the page on the screen.
 *
 * It would find that out by itself, but ignores changes of less than half a per cent. All its heights are in
 * pixels of the screen, so in a long document that puts it pages away from what is in the window, and the text
 * there is not drawn. After larger changes it forgets the heights and guesses them again, and the text moves. */
import type { EditorView } from '@codemirror/view'

/** What the editor knows about heights: a tree of lines, of blocks, and of longer stretches it has not drawn. */
export interface Heights {
  length: number; height: number; spaceAbove?: number
  left?: Heights; right?: Heights; break?: number
  deco?: { widget?: { estimatedHeight: number } } | null
}
/** Parts of the editor that are not in its types. */
interface Insides {
  scaleX: number; scaleY: number
  heightMap: Heights
  heightOracle: { lineHeight: number; charWidth: number; textHeight: number }
  /** Parts of very long lines that it has not drawn. */
  lineGaps: readonly { size: number; displaySize: number }[]
  pixelViewport: { top: number; bottom: number; left: number; right: number }
  /** Converts heights to those in the page, which are smaller in documents beyond `MOST`. */
  scaler: { scale: number }
  paddingTop: number; paddingBottom: number; scrollOffset: number; scrollAnchorHeight: number
  updateViewportLines(): void
}

/** Height in pixels from which on the editor compresses what it has not drawn, as browsers have a limit: about 6,200 pages. */
const MOST = 7e6

let scale = 1
/** The exact scale of the page. */
export const getScale = () => scale

/** Sets it. Also needed when the editor gets a new state, as it starts at 1 then. */
export function setScale(view: EditorView, z: number) {
  scale = z
  const state = (view as unknown as { viewState: Insides }).viewState, by = z / state.scaleY
  const c = view.contentDOM
  // The editor compares this size with the one on the screen, and the original is rounded to whole pixels.
  for (const [name, side] of [['offsetWidth', 'width'], ['offsetHeight', 'height']] as const)
    Object.defineProperty(c, name, { configurable: true, get: () => c.getBoundingClientRect()[side] / scale })
  if (by === 1) return
  // By how much depends on the scale, so there the page would have to be drawn again. The editor does that itself, if only roughly.
  if (state.scaler.scale !== 1 || state.heightMap.height * by > MOST) return
  state.scaleX = state.scaleY = z
  const walk = (h: Heights) => {
    h.height *= by
    if (h.spaceAbove) h.spaceAbove *= by
    if (h.left) walk(h.left)
    if (h.right) walk(h.right)
  }
  walk(state.heightMap)
  for (const g of state.lineGaps) { g.size *= by; g.displaySize *= by }
  for (const k of ['lineHeight', 'charWidth', 'textHeight'] as const) state.heightOracle[k] *= by
  for (const k of ['top', 'bottom', 'left', 'right'] as const) state.pixelViewport[k] *= by
  for (const k of ['paddingTop', 'paddingBottom', 'scrollOffset'] as const) state[k] *= by
  // A negative one means that there is none.
  if (state.scrollAnchorHeight > 0) state.scrollAnchorHeight *= by
  state.updateViewportLines()
}
