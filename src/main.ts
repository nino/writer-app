import './fonts.css'
import './style.css'
import welcome from './welcome.md?raw'
import { EditorState, Text } from '@codemirror/state'
import { EditorView, keymap } from '@codemirror/view'
import { defaultKeymap, history, historyKeymap, undo, redo } from '@codemirror/commands'
import { search, searchKeymap, openSearchPanel } from '@codemirror/search'
import { computeMetrics, metricsCSS, type Settings } from './settings'
import { settings, keepSetting, storedSettings, SETTINGS_KEY } from './stored'
import { getScale, setScale } from './scale'
import { setSpread, spreading, topOfView, setTopOfView } from './spread'
import { setUpPanel, startSettingsWindow } from './panel'
import { frontMatter, parser, section, topBlocks } from './markdown'
import { setSheet } from './measure'
import { clearInfo } from './units'
import { setBoxSheet, setImageBase, whenStale, clearBoxes, clearLinked } from './boxes'
import { layoutField, openBox, separators, relayout, staleBoxes, vaultChanged, setMetrics, getMetrics, pageOf } from './layout'
import { settler, settleNow, settled, insideEmbed, keepingPlace, pageInEmbed, topInside } from './settle'
import { reveal, clicks, whenFollowed } from './reveal'
import { linkSuggestions } from './complete'
import { expecting, getVault, linked, lookAround, notesRead, whenVaultChanges } from './vault'
import { readWiki } from './wiki'
import { sourceBox } from './sourcebox'
import { writingKeys } from './keys'
import { formatting, BUTTONS, keyName } from './format'
import { renderPages } from './print'
import { addIcons, setIcon } from './icons'
import { smartTyping, setSmart, convert } from './smart'
import { smarten, plainen } from './quotes'
import { picturePlaces, addPictures, closePictures, errorText, hover, isPicture, uploading } from './pictures/insert'
import { outlineOf, jumpTo, setUpOutline, startOutlineWindow } from './outline'
import * as files from './files'
import type { Command, Conversion, Outline, Place } from '../electron/bridge'

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T

// ---- page setup

setSmart(settings.smart)

const sheetCSS = document.head.appendChild(document.createElement('style'))
setSheet($('measure'))
setBoxSheet($('measure'))

function applyMetrics() {
  const m = computeMetrics(settings)
  sheetCSS.textContent = metricsCSS(m)
  setMetrics(m)
}

/** Lays the text out again after a change to the settings. */
async function applySettings(name?: keyof Settings) {
  setSmart(settings.smart)
  if (name === 'smart') return
  if (name === 'spread') return applyZoom()
  const { font } = computeMetrics(settings)
  if (!fontsReady(font)) await loadFonts(font)
  applyMetrics()
  applyZoom()
  view.dispatch({ effects: relayout.of(null) })
}

/** Line breaks are only right once the real font is there. */
const SAMPLE = 'aé–ő'
const faces = (font: string) => ['400', 'italic 400', '700', 'italic 700'].flatMap(v => [`${v} 16px ${font}`, `${v} 16px 'Courier Prime'`])
const fontsReady = (font: string) => faces(font).every(f => document.fonts.check(f, SAMPLE))
const loadFonts = (font: string) => Promise.all(faces(font).map(f => document.fonts.load(f, SAMPLE))).catch(() => {})

/** Width of the scrollbar on the screen, as in the stylesheet. */
const SCROLLBAR = 16

function applyZoom() {
  const desk = $('desk'), { pageW } = getMetrics()
  // A window can have no width at all, for example while it is minimised.
  const fit = Math.max(0.05, Math.min(1, (desk.clientWidth - SCROLLBAR) / (pageW + 24)))
  const z = settings.zoom === 'fit' ? fit : (+settings.zoom || 100) / 100
  $('scaler').style.cssText = `width:${desk.clientWidth / z}px;height:${desk.clientHeight / z}px;transform:scale(${z});--z:${z}`
  $<HTMLInputElement>('zoom').value = String(Math.log2(z))
  $('zoom').ariaValueText = $('percent').textContent = `${Math.round(z * 100)}%`
  $('fit').setAttribute('aria-pressed', String(settings.zoom === 'fit'))
  if (!view) return
  setScale(view, z)
  spreadPages()
  view.requestMeasure()
}

const spreadPages = () => setSpread(view, settings.spread, view.state.field(layoutField).breaks.length + 1)

/** The text that stays in place while zooming, and where in the window it is. Kept
 * for a whole drag of the slider, so that rounding does not add up. */
let held: { pos: number; y: number; x: number } | null = null
let letGo = 0

function zoomTo(zoom: string) {
  const s = view.scrollDOM
  if (!held) {
    const r = s.getBoundingClientRect(), sheet = view.contentDOM.getBoundingClientRect()
    const pos = view.posAtCoords({ x: sheet.left + sheet.width / 2, y: r.top + r.height / 2 }, false)
    held = { pos, y: view.coordsAtPos(pos)?.top ?? r.top, x: (s.scrollLeft + s.clientWidth / 2) / s.scrollWidth }
  }
  clearTimeout(letGo)
  letGo = window.setTimeout(() => { held = null }, 400)
  settings.zoom = zoom
  keepSetting('zoom')
  applyZoom()
  const { pos, y, x } = held
  view.dispatch({ effects: EditorView.scrollIntoView(pos, { y: 'center' }) })
  // Text comes into view, gets measured and may move the rest, so look again until it stays.
  let still = 0, tries = 0
  const hold = () => {
    const top = view.coordsAtPos(pos)?.top
    if (top === undefined) view.dispatch({ effects: EditorView.scrollIntoView(pos, { y: 'center' }) })
    else if (Math.abs(top - y) > 0.5) s.scrollTop += (top - y) / view.scaleY
    still = top !== undefined && Math.abs(top - y) <= 1 ? still + 1 : 0
    s.scrollLeft = x * s.scrollWidth - s.clientWidth / 2
    cancelAnimationFrame(holding)
    if (still < 3 && ++tries < 12) holding = requestAnimationFrame(hold)
  }
  hold()
}
let holding = 0

function setUpZoom() {
  const slider = $<HTMLInputElement>('zoom')
  // Equal steps on the slider multiply the size equally, with 100% in the middle.
  const go = (v: number) => zoomTo(String(Math.round(2 ** (Math.abs(v) < 0.08 ? 0 : Math.max(-2, Math.min(2, v))) * 100)))
  slider.oninput = () => go(+slider.value)
  // The next multiple of ten.
  const step = (d: number) => {
    const now = parseInt($('percent').textContent!)
    zoomTo(String(Math.max(25, Math.min(400, (d > 0 ? Math.floor(now / 10) + 1 : Math.ceil(now / 10) - 1) * 10))))
  }
  $('zoom-in').onclick = () => step(1)
  $('zoom-out').onclick = () => step(-1)
  $('fit').onclick = () => zoomTo('fit')
}

// ---- editor

let view: EditorView
let name = 'Welcome.md'
let dirty = false
let mtime = 0
let handle: files.Handle | null = null
let diskReady = false // whether we hold permission to write to `handle`
let loading = false

/** The start of the text, after any front matter, so that opening a file does not open its source box. */
function textStart(doc: Text): number {
  const front = frontMatter(doc)
  if (front) for (let n = doc.lineAt(front.to).number + 1; n <= doc.lines; n++) if (doc.line(n).length) return doc.line(n).from
  return 0
}

const makeState = (text: string) => {
  const doc = Text.of(text.split('\n'))
  return EditorState.create({
    doc, selection: { anchor: textStart(doc) },
    extensions: [
      openBox, layoutField, separators, settler, reveal, sourceBox, clicks, formatting, smartTyping, linkSuggestions, picturePlaces, writingKeys, spreading,
      history(), search({ top: true }),
      EditorState.phrases.of({ next: 'Next', previous: 'Previous', all: 'All', 'match case': 'Match case', regexp: 'Regexp', 'by word': 'By word', replace: 'Replace', 'replace all': 'Replace all' }),
      keymap.of([...searchKeymap, ...historyKeymap, ...defaultKeymap]),
      EditorView.lineWrapping,
      EditorView.contentAttributes.of({ class: 'typo', spellcheck: 'true', autocorrect: 'on', autocapitalize: 'sentences', 'aria-label': 'Document' }),
      EditorView.scrollMargins.of(() => ({ top: 32, bottom: 32 })),
      EditorView.updateListener.of(u => {
        if (u.transactions.length) showStyles()
        if (u.docChanged && !loading) changed()
        if (u.docChanged || u.selectionSet) reportPlace()
        if (u.docChanged || u.selectionSet || u.startState.field(layoutField) !== u.state.field(layoutField)) showCount()
        if (u.docChanged || u.selectionSet || u.startState.field(layoutField) !== u.state.field(layoutField)) reportOutline()
        if (u.startState.field(layoutField).breaks.length !== u.state.field(layoutField).breaks.length) spreadPages()
      }),
    ],
  })
}

function showStyles() {
  for (const { id, on } of BUTTONS) $(id).setAttribute('aria-pressed', String(on(view.state)))
}

function showCount() {
  const l = view.state.field(layoutField)
  const total = l.breaks.length + 1
  // The cursor cannot go into an embedded note, so what counts there is what is on screen.
  const page = pageInEmbed(view) ?? pageOf(l, view.state.selection.main.head)
  $('count').innerHTML = `<span>Page ${page} of ${total}</span> <span class="words">${l.words.toLocaleString('en')} ${l.words === 1 ? 'word' : 'words'}</span>`
}

function setText(text: string) {
  loading = true
  view.setState(makeState(text))
  setScale(view, getScale())
  loading = false
  showStyles()
  showCount()
  reportOutline()
}

// ---- the outline

let showOutline: ((o: Outline) => void) | null = null
let outlining = false, outlineTimer = 0, lastOutline = ''
function reportOutline() {
  if (!outlining || outlineTimer) return
  outlineTimer = window.setTimeout(() => {
    outlineTimer = 0
    if (!outlining) return
    const o = outlineOf(view.state), all = JSON.stringify(o)
    if (all !== lastOutline) showOutline!(o)
    lastOutline = all
  }, 80)
}
/** The outline has been opened or closed. */
function setOutlining(on: boolean) {
  outlining = on
  lastOutline = ''
  $('outline-button').setAttribute('aria-pressed', String(on))
  reportOutline()
}

function setUpOutlining(open: boolean) {
  const button = $('outline-button'), d = files.desktop
  button.onpointerdown = button.onmousedown = e => e.preventDefault()
  if (d) {
    $('outline').remove()
    showOutline = d.outline
    button.onclick = () => d.toggleOutline()
    d.onJump((pos, inside) => jumpTo(view, pos, inside))
    return setOutlining(open)
  }
  const win = $('outline'), { keepIn } = movable(win)
  showOutline = setUpOutline((pos, stay, inside) => {
    if (pos !== null) jumpTo(view, pos, inside)
    if (!stay && !view.state.field(openBox)) view.focus()
  })
  const toggle = (show: boolean) => { win.hidden = !show; keepIn(); setOutlining(show) }
  button.onclick = () => toggle(win.hidden === true)
  $('close-outline').onclick = () => { toggle(false); view.focus() }
}

// ---- links to other files

/** Draws everything again that depends on other files. */
function showLinked() {
  if (!view) return
  for (const line of view.state.doc.iterLines()) if (line.includes('[[')) {
    clearLinked()
    return keepingPlace(view, () => view.dispatch({ effects: vaultChanged.of(null) }))
  }
}

async function followLink(wiki: string | null, source?: string) {
  const link = wiki === null ? { target: '', sub: '' } : readWiki(wiki)!, path = linked(link, source), name = link.target || link.sub || source
  if (!files.desktop) return notice('Links to other files only work in the desktop app.', [['OK', () => {}]])
  if (!link.target && !source) return goTo(link.sub)
  if (!path) return notice(getVault() === null ? `Save this text first. Then the link can lead to “${name}” in the same folder or vault.` : `There is no file “${name}”.`, [['OK', () => {}]])
  if (path === getVault()!.here) return link.sub ? goTo(link.sub) : undefined
  try { await files.desktop.follow(path, link.sub) } catch (e) { notice(`Couldn’t open ${name}: ${(e as Error).message}`, [['OK', () => {}]]) }
}

/** Puts the cursor at a heading or a block with a name. */
function goTo(sub: string) {
  const { doc } = view.state, front = frontMatter(doc)?.to ?? -1
  const at = section(doc, topBlocks(parser.parse(doc.toString())).filter(b => b.from > front), sub)
  if (at) jumpTo(view, at.from)
  else notice(`There is no “${sub.replace(/^\^/, '')}” in ${name}.`, [['OK', () => {}]])
}

// ---- where the reader is, for the next start

/** While a place is being restored, the one on record is still right. */
let restoring = false, placeTimer = 0
function readPlace(): Place {
  const s = view.scrollDOM, { anchor, head } = view.state.selection.main
  const inside = insideEmbed(view)
  if (inside) {
    const l = view.state.field(layoutField)
    return { anchor, head, line: l.starts[inside.embed], inside: inside.line, down: inside.above, left: s.scrollLeft }
  }
  // The editor gives heights in pixels of the screen.
  const y = topOfView(view) * view.scaleY, line = view.lineBlockAtHeight(y)
  return { anchor, head, line: line.from, down: (y - line.top) / view.scaleY, left: s.scrollLeft }
}
function reportPlace() {
  if (!files.desktop || restoring) return
  clearTimeout(placeTimer)
  placeTimer = window.setTimeout(() => { if (!restoring) files.desktop!.place(readPlace()) }, 250)
}

function restorePlace(p: Place) {
  const s = view.scrollDOM, { length } = view.state.doc
  // The file may have become shorter in the meantime.
  const fit = (n: number) => Math.max(0, Math.min(length, n || 0))
  view.dispatch({ selection: { anchor: fit(p.anchor), head: fit(p.head) } })
  restoring = true
  // Text comes into view, gets measured and may move the rest, so look again until it stays.
  let still = 0, tries = 0
  const stop = () => {
    restoring = false
    for (const e of ['wheel', 'keydown', 'pointerdown']) removeEventListener(e, stop, true)
    reportPlace()
  }
  const hold = () => {
    if (!restoring) return
    // Until the note has been read, or if it has become shorter, there is only the place of the link.
    const inside = p.inside === undefined ? undefined : topInside(view, fit(p.line), p.inside)
    const top = (inside ?? view.lineBlockAt(fit(p.line)).top / view.scaleY) + p.down
    const before = s.scrollTop
    if (Math.abs(top - topOfView(view)) > 0.5 / view.scaleY) setTopOfView(view, top)
    s.scrollLeft = p.left
    const l = view.state.field(layoutField)
    still = !expecting() && !l.pending && !l.loose && Math.abs(s.scrollTop - before) <= 1 ? still + 1 : 0
    if (still < 4 && ++tries < 240) requestAnimationFrame(hold)
    else stop()
  }
  for (const e of ['wheel', 'keydown', 'pointerdown']) addEventListener(e, stop, true)
  hold()
}

// ---- saving

let draftTimer = 0, diskTimer = 0, draftFailed = false
function keepDraft() {
  clearTimeout(draftTimer)
  // Once the text is safely in a file, the desktop app needs no second copy of it.
  if (files.desktop && handle && !dirty) return files.dropDraft()
  const ok = files.storeDraft({ name, text: view.state.doc.toString(), dirty, mtime })
  if (!ok && !draftFailed && !files.embedded) notice('No local draft is being kept, because storage is full or blocked. Save to a file so nothing is lost.', [['OK', () => {}]])
  draftFailed = !ok
}

function changed() {
  dirty = true
  clearTimeout(draftTimer)
  // Storing a long text takes a moment, so wait for a longer pause.
  draftTimer = window.setTimeout(keepDraft, 400 + view.state.doc.length / 1500)
  if (handle && diskReady) {
    clearTimeout(diskTimer)
    diskTimer = window.setTimeout(() => save(), 1200)
  }
  showName()
}

let shownTitle = ''
function showName() {
  const field = $<HTMLInputElement>('name')
  if (field.value !== name) field.value = name
  field.readOnly = !!handle
  const title = `${name}\n${dirty}`
  if (files.desktop && title !== shownTitle) files.desktop.title(name, dirty)
  $('caption-name').textContent = dirty ? `${name} *` : name
  shownTitle = title
}

function setHandle(h: files.Handle | null) {
  handle = h
  if (h) name = h.name
  setImageBase(h?.base)
  lookAround()
}

let saving: Promise<void> = Promise.resolve()
/** Saves run one after another, so an older text can never land on top of a newer one. */
function save(force = false): Promise<void> {
  return (saving = saving.then(() => doSave(force)))
}
async function doSave(force: boolean) {
  clearTimeout(diskTimer)
  const h = handle
  if (!h) return
  try {
    if (!force && mtime && (await h.mtime()) !== mtime) return conflict()
    const doc = view.state.doc
    mtime = await h.write(doc.toString())
    dirty = !view.state.doc.eq(doc)
    if (dirty) changed()
  } catch (e) {
    notice(`Couldn’t save ${name}: ${(e as Error).message} Your text is still here and in the local draft.`, [['Try again', () => save(force)], ['Save as…', () => saveAs()], ['Dismiss', () => {}]])
  }
  keepDraft()
  showName()
}

/** Resolves once the text is in a file, or the user has cancelled. */
async function saveCommand(): Promise<void> {
  if (handle) {
    if (!diskReady && !(await connect())) return
    return save()
  }
  if (files.canUseDisk) return saveAs()
  const text = view.state.doc.toString()
  if (files.embedded) {
    try { await navigator.clipboard.writeText(text) } catch { return notice('The clipboard isn’t available here.', [['OK', () => {}]]) }
    return notice('The markdown is on the clipboard.', [['OK', () => {}]])
  }
  files.download(name, text)
  dirty = false
  keepDraft()
  showName()
}

async function saveAs() {
  const h = await files.pickToSave(name)
  if (!h) return
  const untitled = !handle
  setHandle(h)
  diskReady = true
  mtime = 0
  await save(true)
  if (files.desktop) {
    // From here on the draft belongs to the file rather than to an untitled window.
    if (untitled && !dirty) files.dropDraft()
    files.useDraft('file:' + h.base)
    keepDraft()
  }
}

async function connect(): Promise<boolean> {
  if (!handle || !(await handle.ready(true))) return false
  diskReady = true
  hideNotice()
  await checkDisk()
  showName()
  return true
}

function conflict() {
  clearTimeout(diskTimer)
  notice(`${name} was changed by another program since it was last saved here.`, [
    ['Keep this version', () => save(true)],
    ['Load the other one', () => loadFromDisk()],
  ])
}

async function loadFromDisk() {
  const r = await handle!.read()
  mtime = r.mtime
  // Replace only what differs, so the cursor and undo history survive.
  const { text } = r, old = view.state.doc.toString()
  let a = 0, b = 0
  while (a < text.length && a < old.length && text[a] === old[a]) a++
  while (b < text.length - a && b < old.length - a && text[text.length - 1 - b] === old[old.length - 1 - b]) b++
  loading = true
  if (text !== old) view.dispatch({ changes: { from: a, to: old.length - b, insert: text.slice(a, text.length - b) } })
  loading = false
  dirty = false
  keepDraft()
  showName()
}

/** Picks up edits made in other programs. */
async function checkDisk() {
  await saving
  if (!handle || !diskReady) return
  let now: number
  try { now = await handle.mtime() } catch {
    return notice(`${name} was moved or deleted. Your text is still here.`, [['Save as…', () => saveAs()], ['Dismiss', () => {}]])
  }
  if (now === mtime) { if (dirty) save(); return }
  if (dirty) conflict()
  else await loadFromDisk()
}

/** Runs `go`, which replaces the document, once nothing can be lost by it. */
async function replaceDocument(go: () => void) {
  if (handle && diskReady) {
    if (dirty) await save()
    if (!dirty) go()
    return
  }
  if (!dirty) return go()
  notice('This draft isn’t in a file yet.', [[files.embedded ? 'Copy the text' : 'Save it first', () => saveCommand()], ['Discard it', go], ['Cancel', () => {}]])
}

function adopt(text: string, newName: string, h: files.Handle | null, time: number) {
  name = newName
  setHandle(h)
  diskReady = false
  if (!h) files.forget()
  mtime = time
  dirty = false
  setText(text)
  keepDraft()
  showName()
  view.focus()
}

async function openFile(f: files.Handle | File) {
  if (f instanceof File) return adopt(await files.readCopy(f), f.name, null, 0)
  const { text, mtime } = await f.read()
  adopt(text, f.name, f, mtime)
  diskReady = await f.ready(true)
  showName()
}

function notice(text: string, actions: [string, () => void][]) {
  const el = $('notice')
  el.replaceChildren(text, ...actions.map(([label, run]) => {
    const b = document.createElement('button')
    b.type = 'button'
    b.textContent = label
    b.onclick = () => { hideNotice(); run() }
    return b
  }))
  el.hidden = false
}
const hideNotice = () => { $('notice').hidden = true }

// ---- controls

/** Lets a window be moved by its title bar. */
function movable(win: HTMLElement) {
  /** Moves the window, but never so far that its title bar cannot be reached. */
  const moveTo = (x: number, y: number) => {
    const bottom = $('status').getBoundingClientRect().top
    win.style.left = `${Math.max(60 - win.offsetWidth, Math.min(x, innerWidth - 60))}px`
    win.style.top = `${Math.max(0, Math.min(y, bottom - 24))}px`
    win.style.right = win.style.bottom = 'auto'
  }
  const keepIn = () => { if (!win.hidden && win.style.left) moveTo(parseFloat(win.style.left), parseFloat(win.style.top)) }
  addEventListener('resize', keepIn)
  const title = win.querySelector<HTMLElement>('.title')!
  title.onpointerdown = e => {
    if (e.button || (e.target as Element).closest('button')) return
    const x = e.clientX - win.offsetLeft, y = e.clientY - win.offsetTop
    title.setPointerCapture(e.pointerId)
    title.onpointermove = e => moveTo(e.clientX - x, e.clientY - y)
    title.onpointerup = title.onpointercancel = () => { title.onpointermove = null }
  }
  return { moveTo, keepIn }
}

/** In the desktop app, the settings have a window of their own. In a browser they are part of the page. */
function setUpSettings() {
  const button = $('setup')
  if (files.desktop) {
    $('panel').remove()
    button.removeAttribute('aria-expanded')
    button.removeAttribute('aria-controls')
    button.onclick = () => {
      const r = button.getBoundingClientRect()
      files.desktop!.settings({ x: r.left, y: r.bottom + 4 })
      view.focus()
    }
    return
  }
  const panel = $('panel')
  const { moveTo, keepIn } = movable(panel)
  const toggle = (show: boolean) => {
    panel.hidden = !show
    button.setAttribute('aria-expanded', String(show))
    if (!show) return
    // Below the button at first, and later where it was left.
    const r = button.getBoundingClientRect()
    if (!panel.style.left) moveTo(Math.max(12, Math.min(r.left, innerWidth - panel.offsetWidth - 12)), Math.min(r.bottom + 4, innerHeight - panel.offsetHeight - 8))
    else keepIn()
    panel.focus()
  }
  setUpPanel({ changed: applySettings, convert: async how => convertAll(how), close: () => { toggle(false); view.focus() } })
  button.onclick = () => toggle(panel.hidden === true)
}

const convertAll = (how: Conversion) => convert(view, how === 'smarten' ? smarten : plainen)

/** Settings made in the settings window, or in another tab. The zoom is up to each window. */
function followSettings() {
  const read = () => {
    const now = { ...storedSettings(), zoom: settings.zoom }
    if (JSON.stringify(now) === JSON.stringify(settings)) return
    const onlySmart = JSON.stringify({ ...now, smart: settings.smart }) === JSON.stringify(settings)
    Object.assign(settings, now)
    if (!onlySmart) view.plugin(sourceBox)?.close(0)
    applySettings(onlySmart ? 'smart' : undefined)
  }
  addEventListener('storage', e => { if (e.key === SETTINGS_KEY || e.key === null) read() })
  read()
}

function printPages() {
  settleNow(view)
  $('paper-out').innerHTML = renderPages(view.state.field(layoutField))
  // Pictures that wait to be scrolled to would be missing on paper.
  for (const img of $('paper-out').querySelectorAll('img')) img.loading = 'eager'
}
/** Waits for the pictures on the printed pages, but not forever. */
const picturesLoaded = () => Promise.race([
  Promise.all([...$('paper-out').querySelectorAll('img')].map(i => i.decode().catch(() => {}))),
  new Promise(r => setTimeout(r, 10_000)),
])
const clearPages = () => $('paper-out').replaceChildren()

async function exportPDF() {
  await notesRead()
  printPages()
  await picturesLoaded()
  try { await files.desktop!.pdf(name) }
  catch (e) { notice(`Couldn’t export the PDF: ${(e as Error).message}`, [['OK', () => {}]]) }
  finally { clearPages() }
}

/** The window is about to close: let it, unless text would be lost. */
async function closeWindow(quit = false) {
  const d = files.desktop!
  if (uploading()) {
    d.stay()
    return notice('A picture is still being uploaded.', [['Wait', () => {}], ['Close anyway', () => finishClosing()]])
  }
  return finishClosing(quit)
}
async function finishClosing(quit = false) {
  const d = files.desktop!
  if (handle) {
    if (dirty) await save()
    await saving
    if (dirty) return d.stay() // a notice says why
  } else if (quit && files.storeDraft({ name, text: view.state.doc.toString(), dirty, mtime })) {
    // The next start brings the window back, with its text.
  } else if (dirty && view.state.doc.length) {
    const answer = await d.confirmClose(name)
    if (answer === 'save') await saveCommand()
    if (answer === 'cancel' || (answer === 'save' && dirty)) return d.stay()
    files.dropDraft()
  } else files.dropDraft()
  clearTimeout(draftTimer)
  clearTimeout(placeTimer)
  if (!restoring) await d.place(readPlace())
  closing = true
  return d.close()
}
let closing = false

/** The title bar and frame of the desktop app’s windows. */
function setUpFrame(mac: boolean) {
  const d = files.desktop!, root = document.documentElement, grip = $('grip')
  root.classList.add('desktop')
  $('caption').hidden = grip.hidden = false
  $('menu').hidden = mac // it has a menu bar
  $('menu').onclick = () => { const r = $('menu').getBoundingClientRect(); d.menu(r.left, r.bottom) }
  $('minimize').onclick = () => d.minimize()
  $('maximize').onclick = () => d.maximize()
  $('close-window').onclick = () => closeWindow()
  // The buttons leave the cursor in the text.
  $('caption').addEventListener('mousedown', e => e.preventDefault())
  const focused = () => root.classList.toggle('inactive', !document.hasFocus())
  addEventListener('focus', focused)
  addEventListener('blur', focused)
  focused()
  grip.onpointerdown = e => {
    const w = outerWidth - e.screenX, h = outerHeight - e.screenY
    grip.setPointerCapture(e.pointerId)
    grip.onpointermove = m => d.resize(w + m.screenX, h + m.screenY)
    grip.onlostpointercapture = () => { grip.onpointermove = null }
    e.preventDefault()
  }
}

/** A window that takes up the whole screen has no frame or shadow. */
function setFilled(filled: boolean) {
  document.documentElement.classList.toggle('filled', filled)
  setIcon('maximize', filled ? 'restore' : 'maximize')
  $('maximize').title = $('maximize').ariaLabel = filled ? 'Restore' : 'Maximise'
}

function setUpDesktop() {
  const d = files.desktop!
  const inField = () => /^(INPUT|TEXTAREA)$/.test(document.activeElement?.tagName ?? '')
  const commands: Record<Command, () => void> = {
    save: saveCommand, saveAs, pdf: exportPDF, close: () => closeWindow(), quit: () => closeWindow(true),
    print: () => $('print').click(),
    setup: () => $('setup').click(),
    smarten: () => { view.plugin(sourceBox)?.close(0); d.converted(convertAll('smarten')) },
    plainen: () => { view.plugin(sourceBox)?.close(0); d.converted(convertAll('plainen')) },
    uploads: () => {},
    filled: () => setFilled(true), framed: () => setFilled(false),
    outlined: () => setOutlining(true), unoutlined: () => setOutlining(false),
    find: () => openSearchPanel(view),
    undo: () => { inField() ? document.execCommand('undo') : undo(view) },
    redo: () => { inField() ? document.execCommand('redo') : redo(view) },
  }
  d.onCommand(c => commands[c]())
}

async function takePictures(pictures: File[], pos: number) {
  if (!files.desktop) return notice('Pictures can only be uploaded in the desktop app.', [['OK', () => {}]])
  let keys
  try { keys = await files.desktop.keys() } catch (e) { return notice(errorText(e), [['Open the settings', askForKeys], ['Cancel', () => {}]]) }
  if (keys.missing.length) return notice('Uploading pictures needs your keys for Backblaze B2.', [['Enter them', askForKeys], ['Cancel', () => {}]])
  addPictures(view, pictures, Math.min(pos, view.state.doc.length), keys.altText)
}
const askForKeys = () => { files.desktop!.settings(undefined, 'uploads') }

function setUpControls() {
  movable($('pictures'))
  $('close-pictures').onclick = $('pictures-done').onclick = () => { closePictures(view); view.focus() }
  addIcons()
  for (const { id, key, run } of BUTTONS) {
    const b = $(id)
    b.title += ` (${keyName(key)})`
    // Pressing the button must not take the cursor out of the text.
    b.onpointerdown = b.onmousedown = e => e.preventDefault()
    b.onclick = () => { run(view); if (!view.hasFocus && !view.state.field(openBox)) view.focus() }
  }
  $('new').onclick = () => files.desktop ? files.desktop.newWindow() : replaceDocument(() => adopt('', 'Untitled.md', null, 0))
  $('open').onclick = () => files.desktop ? files.desktop.open() : replaceDocument(async () => {
    const picked = await files.pickToOpen()
    if (picked) openFile(picked)
  })
  $('save').onclick = () => saveCommand()
  $('print').onclick = async () => { await notesRead(); printPages(); await picturesLoaded(); window.print() }
  addEventListener('beforeprint', () => { if (!$('paper-out').firstChild) printPages() })
  addEventListener('afterprint', clearPages)
  if (files.embedded) { $('print').hidden = true; $('save').title = $('save').ariaLabel = 'Copy markdown' }
  const nameField = $<HTMLInputElement>('name')
  nameField.onchange = () => {
    name = nameField.value.trim() || 'Untitled.md'
    if (!/\.\w+$/.test(name)) name += '.md'
    keepDraft()
    showName()
  }
  nameField.onkeydown = e => { if (e.key === 'Enter') view.focus() }

  if (!files.desktop) addEventListener('keydown', e => {
    if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey) return
    if (e.key === 's') { e.preventDefault(); saveCommand() }
    if (e.key === 'o') { e.preventDefault(); $('open').click() }
  })
  addEventListener('dragover', e => {
    if (!e.dataTransfer?.types.includes('Files')) return
    e.preventDefault()
    const onPage = $('desk').contains(e.target as Node) && [...e.dataTransfer.items].some(i => i.type.startsWith('image/'))
    hover(view, files.desktop && onPage ? { x: e.clientX, y: e.clientY } : null)
  }, true)
  addEventListener('dragleave', e => { if (!e.relatedTarget) hover(view, null) }, true)
  addEventListener('paste', e => {
    // Text copied together with a picture of it, as word processors do, is pasted as text.
    if (!view.contentDOM.contains(e.target as Node) || !e.clipboardData || e.clipboardData.types.some(t => t.startsWith('text/'))) return
    const pictures = [...e.clipboardData.files].filter(isPicture)
    if (!pictures.length) return
    e.preventDefault()
    e.stopPropagation()
    takePictures(pictures, view.state.selection.main.head)
  }, true)
  // Links in rendered HTML must not navigate the app away; ⌘ or Ctrl opens them.
  addEventListener('click', e => {
    const a = (e.target as Element).closest?.('a[href]') as HTMLAnchorElement | null
    if (!a) return
    e.preventDefault()
    if ((e.metaKey || e.ctrlKey) && /^(https?|mailto):/i.test(a.href)) open(a.href, '_blank', 'noopener')
  }, true)
  addEventListener('drop', e => {
    const file = e.dataTransfer?.files[0]
    if (!file) return
    e.preventDefault()
    e.stopPropagation()
    hover(view, null)
    const pictures = [...e.dataTransfer!.files].filter(isPicture)
    if (pictures.length) return takePictures(pictures, view.posAtCoords({ x: e.clientX, y: e.clientY }, false))
    if (files.desktop) files.desktop.openDropped(file)
    else replaceDocument(() => openFile(file))
  }, true)
  addEventListener('focus', () => { checkDisk(); lookAround() })
  addEventListener('pagehide', () => { if (!closing) keepDraft() })
  document.addEventListener('visibilitychange', () => { if (document.hidden && !closing) keepDraft() })
  new ResizeObserver(() => {
    applyZoom()
    // Draws what has come into view before the browser paints, and not in the next frame.
    ;(view as unknown as { measure(): void }).measure()
  }).observe($('desk'))
}

async function start() {
  const { desktop } = files
  const info = await desktop?.start()
  if (info) setUpFrame(info.mac)
  applyMetrics()
  await loadFonts(getMetrics().font)

  let problem = ''
  let text = desktop ? '' : welcome
  let disk: files.Handle | null = null
  if (info?.file) {
    disk = files.pathHandle(info.file)
    try {
      const r = await disk.read()
      text = r.text
      mtime = r.mtime
      setHandle(disk)
      diskReady = true
      files.useDraft('file:' + disk.base)
    } catch (e) {
      problem = `Couldn’t open ${disk.name}: ${(e as Error).message}`
      files.useDraft(info.draft)
    }
  } else if (info) files.useDraft(info.draft)

  const draft = files.loadDraft()
  let late = false
  if (diskReady) {
    // Changes that never reached the file, for example because the app was killed.
    if (draft?.dirty && draft.text !== text) {
      text = draft.text
      dirty = true
      late = draft.mtime !== mtime
    }
  } else if (draft) ({ name, text, dirty, mtime } = draft)
  else if (desktop) {
    let known = false
    try { known = !!localStorage.getItem('foolscap.met'); localStorage.setItem('foolscap.met', '1') } catch { /* show it again */ }
    if (known || problem) name = 'Untitled.md'
    else text = welcome
  }

  view = new EditorView({ parent: $('scaler'), state: makeState(text) })
  whenStale(keys => keepingPlace(view, () => view.dispatch({ effects: staleBoxes.of(keys) })))
  whenVaultChanges(showLinked)
  whenFollowed(followLink)
  // The files may have been found before there was a view to show them in.
  if (getVault()) showLinked()
  else if (desktop && !disk) lookAround()
  applyZoom()
  showCount()
  spreadPages()
  let counting = 0
  view.scrollDOM.addEventListener('scroll', () => {
    if (!counting && view.state.field(layoutField).embeds.size) counting = requestAnimationFrame(() => { counting = 0; showCount() })
  })
  setUpSettings()
  followSettings()
  setUpZoom()
  setUpControls()
  setUpOutlining(!!info?.outline)
  if (desktop) {
    setUpDesktop()
    setFilled(info!.filled)
  }
  showName()
  performance.mark('ready')
  if (import.meta.env.DEV || import.meta.env.MODE === 'perf' || desktop) window.foolscap = {
    view, layoutField,
    settle: () => settleNow(view),
    // A layout that owes nothing to earlier ones, for comparison.
    fresh: () => { clearInfo(); clearBoxes(0); return settled(EditorState.create({ doc: view.state.doc, extensions: [openBox, layoutField] })).field(layoutField) },
  }
  if (problem) notice(problem, [['OK', () => {}]])
  if (late) conflict()
  else if (diskReady && dirty) save()
  if (desktop) {
    view.focus()
    desktop.onGoTo(goTo)
    if (info!.goTo) goTo(info!.goTo)
    else if (info!.place) restorePlace(info!.place)
    view.scrollDOM.addEventListener('scroll', reportPlace)
    if (info!.first) for (const id of files.strayDrafts()) desktop.newWindow(id)
    return
  }

  if (draft?.mtime) {
    handle = await files.recall()
    if (handle) {
      if (await handle.ready(false)) { diskReady = true; await checkDisk() }
      else notice(`${name} is open, but this browser needs your permission to write to it again.`, [['Reconnect', () => { connect() }]])
      showName()
    }
  }
}
if (location.hash === '#settings') startSettingsWindow()
else if (location.hash === '#outline') startOutlineWindow()
else start()
