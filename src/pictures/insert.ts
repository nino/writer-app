/** Picture files dropped on the page or pasted: encodes and uploads them, and puts
 * their HTML where they were dropped. Until then only a mark shows the place, so
 * nothing unfinished can end up in the file. */
import { StateEffect, StateField, EditorSelection, type EditorState } from '@codemirror/state'
import { onScreen } from '../spread'
import { EditorView, RectangleMarker, layer } from '@codemirror/view'
import { isolateHistory } from '@codemirror/commands'
import { layoutField } from '../layout'
import { frontMatter } from '../markdown'
import { encodeAndUpload } from './encode'
import { altTextVariant, buildSnippet, escapeAttribute, VARIANT_KEY_PATTERN } from './variants'

const OPTIONS = { displayWidth: 800, linkFull: true, lazy: true, singleLine: false }

export const isPicture = (f: File) => /^image\//.test(f.type) || /\.(heic|heif|avif)$/i.test(f.name)

/** The place under the mouse while files are being dragged. */
const HOVER = 0
interface Place { id: number; pos: number }
const setPlace = StateEffect.define<Place>({ map: (p, changes) => ({ ...p, pos: changes.mapPos(p.pos, 1) }) })
const dropPlace = StateEffect.define<number>()
const places = StateField.define<readonly Place[]>({
  create: () => [],
  update(all, tr) {
    if (all.length && tr.docChanged) all = all.map(p => ({ ...p, pos: tr.changes.mapPos(p.pos, 1) }))
    for (const e of tr.effects) {
      if (e.is(setPlace)) all = [...all.filter(p => p.id !== e.value.id), e.value]
      if (e.is(dropPlace)) all = all.filter(p => p.id !== e.value)
    }
    return all
  },
})

export const picturePlaces = [places, layer({
  above: true, class: 'picture-places',
  update: u => u.docChanged || u.geometryChanged || u.viewportChanged || u.startState.field(places) !== u.state.field(places) || u.startState.field(layoutField) !== u.state.field(layoutField),
  markers: view => onScreen(() => view.state.field(places).flatMap(p => RectangleMarker.forRange(view, p.id === HOVER ? 'hover' : 'waiting', EditorSelection.cursor(p.pos)))),
})]

/** The nearest place between two blocks. */
function between(state: EditorState, pos: number): number {
  const front = frontMatter(state.doc)
  if (front && pos <= front.to) return front.to
  for (const b of state.field(layoutField).blocks) {
    const to = b.from + b.tree.length
    if (pos >= b.from && pos <= to) return pos - b.from < b.tree.length / 2 ? b.from : to
  }
  return pos
}

function insert(view: EditorView, id: number, html: string): boolean {
  const { state } = view, place = state.field(places).find(p => p.id === id)
  if (!place) return false
  const pos = between(state, place.pos), { length } = state.doc
  const newlines = (s: string) => '\n'.repeat(2 - s.length)
  const before = pos ? newlines(/\n*$/.exec(state.sliceDoc(Math.max(0, pos - 2), pos))![0]) : ''
  const after = newlines(/^\n*/.exec(state.sliceDoc(pos, Math.min(length, pos + 2)))![0])
  const text = before + html + after
  view.dispatch({
    changes: { from: pos, insert: text },
    // A cursor at that very place ends up below the picture rather than in its source.
    selection: state.selection.main.empty && state.selection.main.head === pos ? { anchor: pos + text.length } : undefined,
    effects: dropPlace.of(id), userEvent: 'input.drop', annotations: isolateHistory.of('full'),
  })
  return true
}

/** Changes the alt text of an uploaded picture, wherever it is by now. */
function setAlt(view: EditorView, name: string, alt: string) {
  for (const m of view.state.doc.toString().matchAll(/<img\b[^>]*>/g)) {
    const old = m[0].includes(`/${name}/`) && /\balt="([^"]*)"/.exec(m[0])
    if (!old) continue
    const from = m.index + old.index + 5, to = from + old[1].length, text = escapeAttribute(alt)
    if (text !== old[1]) view.dispatch({ changes: { from, to, insert: text }, userEvent: 'input' })
    return
  }
}

export function hover(view: EditorView, at: { x: number; y: number } | null) {
  const now = view.state.field(places).find(p => p.id === HOVER)
  const pos = at && between(view.state, view.posAtCoords(at, false))
  if (pos === null ? now : now?.pos !== pos) view.dispatch({ effects: pos === null ? dropPlace.of(HOVER) : setPlace.of({ id: HOVER, pos }) })
}

let nextId = 1, running = 0
export const uploading = () => running > 0

/** Uploads `files` and shows how far they are in the pictures window. */
export function addPictures(view: EditorView, files: File[], pos: number, canDescribe: boolean) {
  const at = between(view.state, pos)
  for (const file of files) {
    const id = nextId++
    view.dispatch({ effects: setPlace.of({ id, pos: at }) })
    addRow(view, file, id, canDescribe)
  }
  document.getElementById('pictures')!.hidden = false
}

function addRow(view: EditorView, file: File, id: number, canDescribe: boolean) {
  const row = document.createElement('fieldset')
  row.innerHTML = `<legend></legend><progress max="1" value="0"></progress><output></output>
    <label>Alt text, for people who can’t see the picture <input type="text" spellcheck="true"></label>
    <div class="buttons"><button type="button" class="retry" hidden>Try again</button><button type="button" class="copy" hidden>Copy the HTML</button><button type="button" class="describe" disabled>Let Claude write it</button></div>`
  const $ = <T extends HTMLElement>(s: string) => row.querySelector<T>(s)!
  $('legend').textContent = file.name
  const bar = $<HTMLProgressElement>('progress'), message = $('output'), alt = $<HTMLInputElement>('input')
  const retry = $<HTMLButtonElement>('.retry'), copy = $<HTMLButtonElement>('.copy'), describe = $<HTMLButtonElement>('.describe')
  describe.hidden = !canDescribe
  const list = document.getElementById('picture-list')!
  list.append(row)

  const run = async () => {
    running++
    row.dataset.state = 'busy'
    retry.hidden = true
    bar.hidden = false
    message.textContent = 'Waiting…'
    try {
      const image = await encodeAndUpload(file, p => { bar.value = p.fraction; message.textContent = p.message })
      const html = () => buildSnippet(image, { ...OPTIONS, alt: alt.value.trim() })
      row.dataset.state = 'done'
      bar.hidden = true
      if (insert(view, id, html())) message.textContent = 'Uploaded.'
      else {
        message.textContent = 'Uploaded, but its document is no longer open.'
        copy.hidden = false
        copy.onclick = () => navigator.clipboard.writeText(html())
      }
      alt.onchange = () => setAlt(view, image.name, alt.value.trim())
      describe.disabled = false
      describe.onclick = async () => {
        describe.disabled = true
        message.textContent = 'Claude is looking at the picture…'
        try {
          const key = /images\/[^/]+\/[^/]+$/.exec(altTextVariant(image)?.url ?? '')?.[0] ?? ''
          if (!VARIANT_KEY_PATTERN.test(key)) throw new Error('There is no version of the picture to look at.')
          alt.value = await window.desktop!.altText(key)
          setAlt(view, image.name, alt.value)
          message.textContent = 'Uploaded.'
        } catch (e) { message.textContent = plain(e) }
        describe.disabled = false
      }
    } catch (e) {
      row.dataset.state = 'failed'
      bar.hidden = true
      message.textContent = plain(e)
      retry.hidden = false
      retry.onclick = () => { run() }
      document.getElementById('pictures')!.hidden = false
    } finally { running-- }
  }
  run()
}

/** Electron puts the name of the call in front of errors from the main process. */
const plain = (e: unknown) => (e as Error).message.replace(/^Error invoking remote method '\w+': (?:\w*Error: )?/, '')

/** Closes the pictures window. Uploads that are not finished carry on, and failed ones are given up. */
export function closePictures(view: EditorView) {
  document.getElementById('pictures')!.hidden = true
  const waiting = view.state.field(places)
  for (const row of document.querySelectorAll<HTMLElement>('#picture-list > *')) if (row.dataset.state !== 'busy') row.remove()
  if (!running && waiting.length) view.dispatch({ effects: waiting.map(p => dropPlace.of(p.id)) })
}
export { plain as errorText }
