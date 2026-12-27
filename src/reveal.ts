/** Hides control characters, and shows the ones the cursor is touching.
 *
 * A line whose control characters are showing keeps the line breaks it has
 * without them: every break is pinned with an explicit <br>, and wrapping is off. The extra
 * characters push the end of that one line to the right and move nothing else.
 * Justified text is pinned too, with the word spacing it has without control
 * characters, so that revealing one does not shift the words before it. */
import { StateEffect, type EditorSelection, type EditorState, type Range } from '@codemirror/state'
import { Decoration, EditorView, ViewPlugin, WidgetType, type DecorationSet, type ViewUpdate } from '@codemirror/view'
import { layoutField, unitIndexAt, getMetrics, unitAt, place, intoNote, openBox } from './layout'
import { readWiki } from './wiki'
import { getVault, linked } from './vault'
import { wikiAttrs } from './render'
import { isStretched, lineBreaks, typesetLines, measureLines, measureBreaks } from './measure'

class Break extends WidgetType {
  constructor(readonly hyphen: boolean, readonly br: boolean) { super() }
  eq(o: Break) { return o.hyphen === this.hyphen && o.br === this.br }
  toDOM() {
    const el = document.createElement('span')
    // The stylesheet adds the hyphen, so that it is not part of the text.
    if (this.hyphen) el.className = 'hyphen'
    if (this.br) el.append(document.createElement('br'))
    return el
  }
  ignoreEvent() { return false }
}

class Bullet extends WidgetType {
  constructor(readonly text: string, readonly width: number, readonly task: boolean) { super() }
  eq(o: Bullet) { return o.text === this.text && o.width === this.width && o.task === this.task }
  toDOM() {
    const el = document.createElement('span')
    el.className = 'hang bullet' + (this.task ? ' task' : '')
    el.style.cssText = hangStyle(this.width)
    el.textContent = this.text
    return el
  }
  ignoreEvent() { return false }
}

/** Stands in for `[^label]`. */
class NoteNumber extends WidgetType {
  constructor(readonly text: string) { super() }
  eq(o: NoteNumber) { return o.text === this.text }
  toDOM() {
    const el = document.createElement('span')
    el.className = 't-note'
    el.textContent = this.text
    return el
  }
  ignoreEvent() { return false }
}

export const hangStyle = (w: number) => `width:${w}px;margin-left:${-w}px`

const pin = Decoration.widget({ widget: new Break(false, true), side: -1 })
const hyphenated = Decoration.widget({ widget: new Break(true, true), side: -1 })
/** The same, as a style of the letter before the break. To the spell-checker, a widget would end the word. */
const hyphenatedLetter = Decoration.mark({ class: 'hyphen-after' })
/** At the end of a sheet, where the gap to the next one already ends the line. */
const onlyHyphen = Decoration.widget({ widget: new Break(true, false), side: -2 })
const conceal = Decoration.replace({})
const control = Decoration.mark({ class: 'control' })

function buildFor(state: EditorState, ranges: readonly { from: number; to: number }[], live: boolean): DecorationSet {
  const l = state.field(layoutField)
  const { units, starts } = l
  const gaps = new Set(l.breakPos)
  const { anchor, head } = state.selection.main
  const touches = (a: number, b: number) => live && ((head >= a && head <= b) || (anchor >= a && anchor <= b))
  const out: Range<Decoration>[] = []
  const m = getMetrics()

  const shown = new Set<number>()
  for (const r of ranges) {
    for (let i = unitIndexAt(l, r.from); i < units.length && starts[i] <= r.to; i++) if (units[i].info && !units[i].virtual) shown.add(i)
  }
  const pinned = [...shown].map(i => units[i]).filter(u => u.justify || u.info!.inline.hides.length)
  measureLines(pinned)
  measureBreaks(pinned)

  for (const i of shown) {
    const { u, from, to } = place(l, i)
    const near = touches(from, to)

    if (u.kind === 'fence' || u.kind === 'hr') {
      const show = u.group ? touches(from + u.group.from, from + u.group.to) : near
      if (to > from) out.push((show ? control : conceal).range(from, to))
      if (!show && u.kind === 'hr') out.push(Decoration.line({ class: 'rule' }).range(from))
      continue
    }

    const text = from + u.prefix.length
    if (u.prefix.length) {
      const { bullet, task } = u.prefix
      // Block markup hangs to the left of the text, so showing it moves nothing at all.
      const show = bullet ? live && head === anchor && head >= from && head < text : near
      const width = u.indent && bullet ? m.listIndent : m.hang
      if (show) out.push(Decoration.mark({ class: 'hang control', attributes: { style: hangStyle(width) } }).range(from, text))
      else if (bullet) out.push(Decoration.replace({ widget: new Bullet(bullet, width, task >= 0) }).range(from, text))
      else out.push(conceal.range(from, text))
    }

    const { marks, hides } = u.info!.inline
    for (const k of marks) if (k.wiki) {
      out.push(Decoration.mark({ attributes: { ...wikiAttrs(k.wiki), title: linked(readWiki(k.wiki)!) ?? (getVault() ? 'There is no such file' : '') } }).range(from + k.from, from + k.to))
    } else out.push(Decoration.mark({ class: k.cls, attributes: k.href ? { 'data-href': k.href, title: k.href } : undefined }).range(from + k.from, from + k.to))
    let end = 0
    for (const h of hides) {
      if (h.from < end) continue
      end = h.to
      const plain = h.text === undefined ? conceal : Decoration.replace({ widget: new NoteNumber(h.text) })
      out.push((touches(from + h.near, from + h.far) ? control : plain).range(from + h.from, from + h.to))
    }
    const stretched = isStretched(u)
    if (stretched) {
      for (const l of typesetLines(u)) {
        if (l.spacing && l.from < l.to) out.push(Decoration.mark({ attributes: { style: `word-spacing:${l.spacing}px` } }).range(from + l.from, from + l.to))
      }
    }
    if (hides.length || stretched) {
      out.push(Decoration.line({ class: 'pinned' }).range(from))
      for (const b of lineBreaks(u)) {
        const hyphen = u.justify && u.info!.hyphens?.includes(b)
        if (hyphen && !gaps.has(from + b) && !hides.some(h => h.from < b && h.to >= b)) out.push(hyphenatedLetter.range(from + b - 1, from + b))
        else if (!gaps.has(from + b)) out.push((hyphen ? hyphenated : pin).range(from + b))
        else if (hyphen) out.push(onlyHyphen.range(from + b))
      }
    }
  }
  return Decoration.set(out, true)
}

/** Sent when the pointer is released, to catch up with reveals held back during a drag. */
export const settle = StateEffect.define<null>()

export const reveal = ViewPlugin.fromClass(class {
  deco: DecorationSet
  pointer = false
  gone = false
  stop: () => void
  constructor(readonly view: EditorView) {
    this.deco = buildFor(view.state, view.visibleRanges, view.hasFocus)
    // Revealing characters under a pressed pointer would turn a click into a small selection.
    const down = (e: PointerEvent) => { this.pointer = e.button === 0 && !asksForMenu(e) }
    const up = () => {
      if (!this.pointer) return
      this.pointer = false
      setTimeout(() => { if (!this.gone) view.dispatch({ effects: settle.of(null) }) })
    }
    view.contentDOM.addEventListener('pointerdown', down)
    addEventListener('pointerup', up)
    addEventListener('pointercancel', up)
    this.stop = () => {
      view.contentDOM.removeEventListener('pointerdown', down)
      removeEventListener('pointerup', up)
      removeEventListener('pointercancel', up)
    }
  }
  update(u: ViewUpdate) {
    const changed = u.startState.field(layoutField) !== u.state.field(layoutField)
    if (this.pointer && !changed && !u.viewportChanged) return
    if (changed || u.selectionSet || u.viewportChanged || u.focusChanged || u.transactions.some(t => t.effects.some(e => e.is(settle)))) {
      this.deco = buildFor(u.state, u.view.visibleRanges, u.view.hasFocus)
    }
  }
  destroy() { this.gone = true; this.stop() }
}, { decorations: p => p.deco })

export const pointerIsDown = (view: EditorView) => view.plugin(reveal)?.pointer ?? false

/** The number of the footnote referred to at `pos`, or 0. */
export function noteAt(state: EditorState, pos: number): number {
  const { u, from } = unitAt(state, pos)
  const i = u.info?.inline.notes?.findIndex(n => pos >= from + n.from && pos <= from + n.to) ?? -1
  return u.numbers?.[i] ?? 0
}

/** Puts the cursor at the end of a footnote, which opens its source. */
export function editNote(view: EditorView, number: number) {
  const l = view.state.field(layoutField), note = l.notes[number - 1]
  // Those of embedded notes cannot be edited here.
  if (note && !l.units[note.i].virtual) view.dispatch({ selection: { anchor: place(l, note.i).to }, annotations: intoNote.of(true) })
}

/** What to do when a link to a file is clicked. `source` is the embedded note it is in, if any. Without a link, that note itself is meant. */
let follow = (_wiki: string | null, _source?: string) => {}
export const whenFollowed = (f: typeof follow) => { follow = f }
/** A press on a link that is not over yet, and the selection before it. */
let pressed: { wiki: string; source?: string; x: number; y: number; selection: EditorSelection | null } | null = null

/** Whether the brackets around the link are showing, because the cursor is in it. Then a click moves the cursor as in any text. */
function isOpen(view: EditorView, link: HTMLElement): boolean {
  if (!view.hasFocus || !link.closest('.cm-line')) return false
  const pos = view.posAtDOM(link), { u, from } = unitAt(view.state, pos), { main } = view.state.selection
  const mark = u.info?.inline.marks.find(m => m.wiki && pos >= from + m.from && pos <= from + m.to)
  return !!mark && [main.head, main.anchor].some(p => p >= from + mark.from && p <= from + mark.to)
}

/** A right click, or on a Mac also one with Ctrl. */
const asksForMenu = (e: MouseEvent) => e.button === 2 || (e.button === 0 && e.ctrlKey && /Mac/.test(navigator.platform))

export const clicks = EditorView.domEventHandlers({
  mousedown(e, view) {
    if (asksForMenu(e)) {
      // With Ctrl, the editor would take it for a click that ends the selection.
      if (e.button) return false
      view.focus()
      return true
    }
    const t = e.target as HTMLElement
    pressed = null
    const wiki = t.closest<HTMLElement>('[data-wiki]')
    if (wiki && !e.shiftKey && (e.metaKey || e.ctrlKey || !isOpen(view, wiki))) {
      const inText = !!wiki.closest('.cm-line')
      pressed = {
        wiki: wiki.dataset.wiki!, source: wiki.closest<HTMLElement>('[data-source]')?.dataset.source, x: e.clientX, y: e.clientY,
        selection: inText && !view.state.field(openBox) ? view.state.selection : null,
      }
      // Dragging from a link still selects text.
      if (inText && !e.metaKey && !e.ctrlKey) return false
      e.preventDefault()
      return true
    }
    // An embedded note is only for reading, except for the name next to it, which leads to the link.
    if (t.closest('.embed') && !t.closest('.ghost-tag')) {
      e.preventDefault()
      const link = t.closest<HTMLElement>('[data-href]')
      if (link && (e.metaKey || e.ctrlKey) && /^(https?:|mailto:)/i.test(link.dataset.href!)) open(link.dataset.href, '_blank', 'noopener')
      return true
    }
    if (t.closest('.task')) {
      const { u, from } = unitAt(view.state, view.posAtDOM(t.closest('.task')!))
      if (u.prefix.task < 0) return false
      const at = from + u.prefix.task
      view.dispatch({ changes: { from: at, to: at + 1, insert: view.state.sliceDoc(at, at + 1) === ' ' ? 'x' : ' ' }, userEvent: 'input.toggle' })
      e.preventDefault()
      return true
    }
    const note = t.closest<HTMLElement>('[data-note]')
    if (note) {
      e.preventDefault()
      view.focus()
      editNote(view, +note.dataset.note!)
      return true
    }
    if ((e.metaKey || e.ctrlKey) && t.closest('.t-note')) {
      const number = noteAt(view.state, view.posAtDOM(t.closest('.t-note')!))
      if (number) { e.preventDefault(); view.focus(); editNote(view, number); return true }
    }
    const link = t.closest<HTMLElement>('[data-href]')
    if (link && (e.metaKey || e.ctrlKey) && /^(https?:|mailto:)/i.test(link.dataset.href!)) {
      open(link.dataset.href, '_blank', 'noopener')
      e.preventDefault()
      return true
    }
    return false
  },
  click(e, view) {
    const p = pressed
    pressed = null
    if (!p || Math.hypot(e.clientX - p.x, e.clientY - p.y) > 4) return false
    // The press has moved the cursor into the link, which would open its brackets.
    if (p.selection) view.dispatch({ selection: p.selection })
    follow(p.wiki, p.source)
    return true
  },
  dblclick(e) {
    const t = e.target as HTMLElement, source = t.closest<HTMLElement>('.embed [data-source]')?.dataset.source
    if (!source || t.closest('[data-wiki]')) return false
    follow(null, source)
    return true
  },
})
