/** The floating editor for the source of an HTML block, table or image.
 *
 * It sits on top of the page. The rendered object keeps its place and height
 * underneath, so nothing below it moves until the box closes. */
import { inStrip, onScreen, placeInRows } from './spread'
import { Annotation, EditorSelection, EditorState, Prec } from '@codemirror/state'
import { EditorView, ViewPlugin, keymap, type ViewUpdate } from '@codemirror/view'
import { defaultKeymap, undo, redo } from '@codemirror/commands'
import { openBox, setOpenBox, unitAt, layoutField, unitIndexAt, place, getMetrics, depths } from './layout'
import { completionStatus } from '@codemirror/autocomplete'
import { linkSuggestions } from './complete'
import { pointerIsDown } from './reveal'
import { smartTyping } from './smart'

/** Border and padding between the box's edge and its text. */
const EDGE = 13
/** Advance width of Courier Prime at 1 px. */
const CHAR = 0.6

/** A wide box spans the sheet, a little in from its edges. With very narrow margins
 * the inset shrinks, so that the box still covers what it replaces. */
const inset = () => Math.min(16, Math.max(0, getMetrics().marginX - 12))

const synced = Annotation.define<boolean>()

export const sourceBox = ViewPlugin.fromClass(class {
  inner: EditorView | null = null
  dom: HTMLElement | null = null
  wide = false
  /** The footnote that is being scrolled to before it opens. */
  sought = 0
  constructor(readonly view: EditorView) {}

  update(u: ViewUpdate) {
    const box = u.state.field(openBox)
    if (this.inner && !box) this.tearDown()
    else if (this.inner && box && u.docChanged && !u.transactions.some(t => t.annotation(synced))) queueMicrotask(() => this.pull())
    if (this.inner && u.geometryChanged) this.place()
    if (!box && (u.selectionSet || u.docChanged || u.focusChanged || u.transactions.length)) queueMicrotask(() => this.maybeOpen())
  }

  maybeOpen() {
    const { view } = this
    if (this.inner || !view.hasFocus || pointerIsDown(view) || view.state.field(openBox)) return
    const { from, to, head } = view.state.selection.main
    const { u, from: start, to: end } = unitAt(view.state, head)
    // A box that has not been measured yet opens as soon as it has.
    if (!u.box || !u.ready || from < start || to > end) return
    if (u.number && !this.noteElement(u.number)) return this.seek(u.number)
    this.sought = 0
    view.dispatch({ effects: setOpenBox.of({ from: start, to: end, h: u.h, box: u.box, breakAfter: u.breakAfter }) })
    this.open()
  }

  /** Where a footnote is shown, if that page is on screen or close to it. */
  noteElement(number: number) { return this.view.contentDOM.querySelector<HTMLElement>(`.note[data-note="${number}"]`) }

  /** The number of the open footnote, or 0. */
  noteNumber() {
    const box = this.view.state.field(openBox)
    return box ? unitAt(this.view.state, box.from).u.number ?? 0 : 0
  }

  /** Scrolls to the foot of the page with a footnote, then tries again to open it. */
  seek(number: number) {
    const { view } = this, l = view.state.field(layoutField)
    if (this.sought === number) { this.sought = 0; return }
    this.sought = number
    const page = l.breaks.findIndex(b => b.foot?.some(p => p.id === number))
    const pos = Math.min(page < 0 ? view.state.doc.length : l.breakPos[page], view.state.doc.length)
    view.dispatch({ effects: EditorView.scrollIntoView(pos, { y: 'center' }) })
    view.requestMeasure({ read: () => {}, write: () => { queueMicrotask(() => this.maybeOpen()) } })
  }

  open() {
    const { view } = this
    const box = view.state.field(openBox)!
    const { anchor, head } = view.state.selection.main
    const dom = this.dom = document.createElement('div')
    dom.className = 'source-box'
    const m = getMetrics()
    this.wide = m.marginX - EDGE <= inset()
    // A picture stays visible below its one line of source; anything else is covered completely.
    const note = this.noteElement(this.noteNumber())
    if (box.box.type !== 'image' && box.box.type !== 'embed') dom.style.minHeight = `${(note?.offsetHeight ?? box.h) + 16}px`
    dom.innerHTML = `<div class="source-label">${box.box.type === 'html' ? 'HTML' : box.box.type}</div>`
    view.scrollDOM.append(dom)

    const leave = (dir: -1 | 1) => { this.close(dir); return true }
    const atEdge = (dir: -1 | 1, vertical: boolean) => (inner: EditorView) => {
      const { main } = inner.state.selection
      if (!main.empty) return false
      if (vertical) {
        // Source lines wrap, so compare heights rather than line numbers.
        const here = inner.coordsAtPos(main.head, main.assoc || 1), edge = inner.coordsAtPos(dir < 0 ? 0 : inner.state.doc.length)
        if (here && edge && Math.abs(here.top - edge.top) > 5) return false
      } else if (main.head !== (dir < 0 ? 0 : inner.state.doc.length)) return false
      // Front matter only counts at the very start of a file, so nothing can go in front of it.
      if (dir < 0 && box.box.type === 'front matter') return false
      return leave(dir)
    }
    /** To the start or end of the line, then of the next one, and out of the box after the last. */
    const byLine = (dir: -1 | 1, extend: boolean) => (inner: EditorView) => {
      if (!extend && atEdge(dir, false)(inner)) return true
      const { doc, selection: { main } } = inner.state
      const pos = extend ? main.head : dir > 0 ? main.to : main.from
      const past = Math.max(0, Math.min(doc.length, pos + dir)), line = doc.lineAt(past), to = dir > 0 ? line.to : line.from
      inner.dispatch({ selection: EditorSelection.single(extend ? main.anchor : to, to), scrollIntoView: true, userEvent: 'select' })
      return true
    }
    const inner = this.inner = new EditorView({
      parent: dom,
      state: EditorState.create({
        doc: view.state.sliceDoc(box.from, box.to),
        selection: { anchor: anchor - box.from, head: head - box.from },
        extensions: [
          // Escape is for the list of suggestions if there is one, but not while they are only being looked for.
          Prec.highest(keymap.of([{ key: 'Escape', run: v => completionStatus(v.state) !== 'active' && (box.box.type === 'embed' ? this.leaveEmbed() : leave(1)) }])),
          linkSuggestions,
          Prec.highest(keymap.of([
            { key: 'ArrowUp', run: atEdge(-1, true) }, { key: 'ArrowDown', run: atEdge(1, true) },
            { key: 'ArrowLeft', run: atEdge(-1, false) }, { key: 'ArrowRight', run: atEdge(1, false) },
            { key: 'Alt-ArrowUp', run: byLine(-1, false), shift: byLine(-1, true) },
            { key: 'Alt-ArrowDown', run: byLine(1, false), shift: byLine(1, true) },
            { key: 'Mod-Enter', run: () => leave(1) },
            { key: 'Mod-z', run: () => undo(view), preventDefault: true },
            { key: 'Mod-y', mac: 'Mod-Shift-z', run: () => redo(view), preventDefault: true },
            { key: 'Mod-Shift-z', run: () => redo(view), preventDefault: true },
          ])),
          box.box.type === 'footnote' ? smartTyping : [],
          keymap.of(defaultKeymap),
          EditorView.lineWrapping,
          EditorView.contentAttributes.of({ 'aria-label': `Source of ${box.box.type}`, spellcheck: String(box.box.type === 'footnote') }),
          EditorView.updateListener.of(u => { if (u.docChanged) this.fit(u.state) }),
          EditorView.updateListener.of(u => {
            if ((!u.docChanged && !u.selectionSet) || u.transactions.some(t => t.annotation(synced))) return
            const at = view.state.field(openBox)
            if (!at) return
            const changes: { from: number; to: number; insert: string }[] = []
            u.changes.iterChanges((a, b, _c, _d, text) => changes.push({ from: at.from + a, to: at.from + b, insert: text.toString() }))
            const { anchor, head } = u.state.selection.main
            view.dispatch({
              changes, selection: EditorSelection.single(at.from + anchor, at.from + head),
              annotations: synced.of(true),
              userEvent: u.transactions.map(t => t.isUserEvent('delete') ? 'delete' : 'input.type')[0] ?? 'select',
            })
          }),
          EditorView.domEventHandlers({
            // Switching to another window also blurs the box, and should not close it.
            blur: () => { setTimeout(() => { if (this.inner === inner && document.hasFocus() && !inner.hasFocus) this.close(0) }) },
          }),
        ],
      }),
    })
    // The box needs its place before it gets focus, or the browser scrolls to where it isn't.
    this.fit(inner.state)
    this.moveTo(this.findPlace())
    inner.contentDOM.focus({ preventScroll: true })
    this.show()
  }

  /** Scrolls only as far as needed to have the whole box in view, or else its cursor. */
  show() {
    const { view, inner, dom } = this
    if (!inner || !dom) return
    const r = dom.getBoundingClientRect(), s = view.scrollDOM.getBoundingClientRect()
    const margin = 28 * view.scaleY
    const top = s.top + margin, bottom = s.bottom - margin
    if (r.height > bottom - top) inner.dispatch({ effects: EditorView.scrollIntoView(inner.state.selection.main.head) })
    else if (r.top < top) view.scrollDOM.scrollTop -= (top - r.top) / view.scaleY
    else if (r.bottom > bottom) view.scrollDOM.scrollTop += (r.bottom - bottom) / view.scaleY
  }

  /** Copies the document's text back into the box, after an undo for example. */
  pull() {
    const { view, inner } = this
    const box = view.state.field(openBox)
    if (!inner || !box) return
    const text = view.state.sliceDoc(box.from, box.to)
    const old = inner.state.doc.toString()
    if (text === old) return
    let a = 0
    while (a < text.length && a < old.length && text[a] === old[a]) a++
    let b = 0
    while (b < text.length - a && b < old.length - a && text[text.length - 1 - b] === old[old.length - 1 - b]) b++
    const { anchor, head } = view.state.selection.main
    const clamp = (p: number) => Math.min(Math.max(p - box.from, 0), text.length)
    inner.dispatch({
      changes: { from: a, to: old.length - b, insert: text.slice(a, text.length - b) },
      selection: EditorSelection.single(clamp(anchor), clamp(head)),
      annotations: synced.of(true),
    })
  }

  /** Closes the box, moving the cursor before (-1) or after (1) it, or leaving focus alone (0). */
  close(dir: -1 | 0 | 1) {
    const { view } = this
    const box = view.state.field(openBox)
    if (!box) return
    this.tearDown()
    const number = unitAt(view.state, box.from).u.number
    view.dispatch({ effects: setOpenBox.of(null) })
    const l = view.state.field(layoutField)
    const text = (i: number) => !l.units[i].virtual && l.units[i].kind !== 'sep' && l.units[i].kind !== 'tail'
    const { main } = view.state.selection
    const inside = main.head >= box.from && main.head <= box.to
    if (!dir && !inside) return
    // From a footnote, the cursor goes back to where the text refers to it.
    const ref = number && l.notes[number - 1]
    if (ref) {
      const { u, from } = place(l, ref.ref)
      const at = u.info!.inline.notes!.find((_, i) => u.numbers![i] === number)
      if (at) view.dispatch({ selection: { anchor: from + at.to }, scrollIntoView: dir !== 0 })
      if (dir) view.focus()
      return
    }
    // The source may have turned into several units, so search from its edges.
    let target = -1
    if (dir < 0) {
      for (let i = unitIndexAt(l, box.from) - 1; i >= 0 && target < 0; i--) {
        if (text(i)) target = place(l, i).to
      }
    } else {
      for (let i = unitIndexAt(l, box.to) + 1; i < l.units.length && target < 0; i++) {
        if (text(i)) target = l.starts[i]
      }
    }
    if (target >= 0) view.dispatch({ selection: { anchor: target }, scrollIntoView: dir !== 0 })
    else if (dir < 0) view.dispatch({ changes: { from: 0, insert: '\n\n' }, selection: { anchor: 0 }, scrollIntoView: true, userEvent: 'input' })
    else if (dir > 0) {
      const at = box.to
      view.dispatch({ changes: { from: at, insert: '\n\n' }, selection: { anchor: at + 2 }, scrollIntoView: true, userEvent: 'input' })
    }
    if (dir) view.focus()
  }

  /** Closes the box of an embedded note without scrolling: the text after it may be many pages away,
   * and is often another embedded note, which would open next. So the cursor goes to the closest ordinary text. */
  leaveEmbed() {
    const { view } = this, box = view.state.field(openBox)
    if (!box) return false
    this.tearDown()
    const l = view.state.field(layoutField), at = unitIndexAt(l, box.from)
    const text = (i: number) => !l.units[i].virtual && !l.units[i].box && l.units[i].kind !== 'sep' && l.units[i].kind !== 'tail'
    let i = at - 1
    while (i >= 0 && !text(i)) i--
    if (i < 0) for (i = at + 1; i < l.units.length && !text(i);) i++
    const { from, to } = i < l.units.length ? place(l, i) : { from: -1, to: -1 }
    // With nowhere to go, the cursor stays, but would open the box again if the text had the focus.
    if (from >= 0) { view.dispatch({ effects: setOpenBox.of(null), selection: { anchor: i < at ? to : from } }); view.contentDOM.focus({ preventScroll: true }) }
    else { view.contentDOM.blur(); view.dispatch({ effects: setOpenBox.of(null) }) }
    return true
  }

  /** Keeps the source in line with the text column while it fits there. Once a line
   * needs more room the box stays wide until it closes, so it never jumps back and forth. */
  fit(state: EditorState) {
    const m = getMetrics()
    // Notes are prose, whose lines are always long.
    if (!this.wide && this.view.state.field(openBox)?.box.type !== 'footnote') {
      const char = CHAR * parseFloat(getComputedStyle(this.dom!.querySelector('.cm-content')!).fontSize)
      for (const line of state.doc.iterLines()) {
        if (line.replace(/\t/g, '    ').length * char > m.contentW) { this.wide = true; this.place(); break }
      }
    }
    this.dom!.style.width = `${this.wide ? m.pageW - 2 * inset() : m.contentW + 2 * EDGE}px`
  }

  findPlace() {
    const { view } = this
    const box = view.state.field(openBox)
    if (!box) return null
    const number = this.noteNumber()
    const note = number ? this.noteElement(number) : null
    if (number && !note) return null // scrolled out of view, and has not moved
    // The gap before a page break belongs to the same block, so measure from the bottom of the slot.
    // The editor gives positions of blocks in pixels of the screen, not of the page.
    const block = view.lineBlockAt(box.from)
    const l = view.state.field(layoutField), h = depths(l, unitIndexAt(l, box.from)).at(-1) || box.h
    const y = inStrip(() => note ? note.getBoundingClientRect().top : view.documentTop + block.bottom - h * view.scaleY)
    return onScreen(() => placeInRows(view, y, this.wide ? inset() : getMetrics().marginX - EDGE))
  }

  moveTo(at: { top: number; left: number } | null) {
    if (at && this.dom) { this.dom.style.top = `${at.top - 9}px`; this.dom.style.left = `${at.left}px` }
  }

  place() {
    this.view.requestMeasure({ key: this, read: () => this.findPlace(), write: at => this.moveTo(at) })
  }

  tearDown() {
    const { inner, dom } = this
    this.inner = this.dom = null
    inner?.destroy()
    dom?.remove()
  }
  destroy() { this.tearDown() }
})
