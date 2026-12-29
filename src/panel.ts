/** The settings: a form that is part of the page in a browser, and a window in the desktop app. */
import type { Conversion, KeyStatus } from '../electron/bridge'
import { PAPERS, FONTS, type Settings } from './settings'
import { settings, keepSetting } from './stored'
import { LANGUAGES } from './hyphenate'
import { addIcons } from './icons'
import { errorText } from './pictures/insert'
import { desktop } from './files'
import { canSpread } from './spread'

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T

interface Uses {
  changed(name: keyof Settings): void
  /** Converts the quotes, dashes and ellipses of the document. Returns the number of changes, or null without a document. */
  convert(how: Conversion): Promise<number | null>
  close(): void
}

export function setUpPanel({ changed, convert, close }: Uses) {
  const panel = $<HTMLFormElement>('panel')
  const options = (o: Record<string, { label: string }>) => Object.entries(o).map(([k, v]) => new Option(v.label, k))
  $('paper').append(...options(PAPERS), new Option('Custom', 'custom'))
  $('font').append(...options(FONTS))
  $('hyphens').append(new Option('None', 'none'), ...options(LANGUAGES))
  for (const f of panel.querySelectorAll<HTMLInputElement | HTMLSelectElement>('input, select')) {
    if (f.type === 'checkbox') (f as HTMLInputElement).checked = !!settings[f.name as keyof Settings]
    else f.value = String(settings[f.name as keyof Settings])
  }
  // One highlight for the mouse and the arrow keys.
  panel.addEventListener('pointermove', e => {
    const o = (e.target as Element).closest('option')
    if (o && o !== document.activeElement) o.focus({ preventScroll: true })
  })
  const custom = () => {
    $('custom').hidden = settings.paper !== 'custom'
    $('for-gap').hidden = settings.paragraphs === 'indent'
    $('for-indent').hidden = settings.paragraphs !== 'indent'
    $<HTMLSelectElement>('hyphens').disabled = !settings.justify
  }
  $('for-spread').hidden = !canSpread
  custom()
  panel.addEventListener('input', e => {
    const f = e.target as HTMLInputElement
    if (f.type === 'number' && (f.value === '' || !f.checkValidity())) return
    if (!(f.name in settings)) return
    const name = f.name as keyof Settings
    ;(settings as any)[name] = f.type === 'checkbox' ? f.checked : f.type === 'number' ? +f.value : f.value
    keepSetting(name)
    custom()
    changed(name)
  })
  for (const how of ['smarten', 'plainen'] as const) $(how).onclick = async () => {
    const n = await convert(how)
    $('converted').hidden = false
    $('converted').textContent = n === null ? 'No document is open.' : n ? `${n.toLocaleString('en')} ${n === 1 ? 'place' : 'places'} changed. Undo takes it back.` : 'There was nothing to change.'
  }
  if (desktop) setUpKeys()
  $('close-setup').onclick = $('done').onclick = close
  panel.onsubmit = e => e.preventDefault()
  panel.addEventListener('keydown', e => { if (e.key === 'Escape') close() })
}

/** The field for the upload keys. They go to the main process, and are never shown again. */
function setUpKeys() {
  const d = desktop!, field = $<HTMLTextAreaElement>('keys'), says = $('key-status')
  $('uploads').hidden = false
  field.placeholder = 'B2_APPLICATION_KEY_ID=…\nB2_APPLICATION_KEY=…\nBUCKET_NAME=…\nBUCKET_URL=https://…\nANTHROPIC_API_KEY=… (optional)'
  const show = (k: KeyStatus) => {
    says.textContent = !k.any ? 'No keys are stored yet.'
      : k.missing.length ? `Still missing: ${k.missing.join(', ')}.`
      : `Pictures go to the bucket ${k.bucket}. ${k.altText ? 'Claude can write alt text.' : 'With an Anthropic key, Claude can write alt text.'}`
    $('forget-keys').hidden = !k.any
  }
  const attempt = (call: () => Promise<KeyStatus>) => async () => {
    try { show(await call()); field.value = '' } catch (e) { says.textContent = errorText(e); $('forget-keys').hidden = false }
  }
  attempt(() => d.keys())()
  $('store-keys').onclick = attempt(() => { says.textContent = 'Checking…'; return d.storeKeys(field.value) })
  $('forget-keys').onclick = attempt(() => d.forgetKeys())
}

/** Makes this page the settings window: a transparent one that is as large as the form and its shadow. */
export function startSettingsWindow() {
  const d = desktop!, panel = $('panel')
  document.title = 'Settings'
  document.documentElement.classList.add('settings')
  addIcons()
  // The other windows notice the change in the storage they share.
  setUpPanel({ changed() {}, convert: d.convert, close: () => window.close() })
  panel.hidden = false

  const focused = async () => {
    document.documentElement.classList.toggle('inactive', !document.hasFocus())
    if (!document.hasFocus()) return
    panel.style.setProperty('--room', `${screen.availHeight}px`)
    // With several documents it should be clear which one is meant.
    const { name, count } = await d.front()
    $('convert-what').textContent = count > 1 ? `Convert all of ${name}` : 'Convert the whole document'
  }
  addEventListener('focus', focused)
  addEventListener('blur', focused)
  panel.style.setProperty('--room', `${screen.availHeight}px`)

  d.onCommand(command => {
    if (command === 'uploads') {
      $('uploads').scrollIntoView({ block: 'nearest' })
      return $('keys').focus()
    }
    const inField = /^(INPUT|TEXTAREA)$/.test(document.activeElement?.tagName ?? '')
    if (inField && (command === 'undo' || command === 'redo')) document.execCommand(command)
    else d.relay(command)
  })
  // Outline on the left and top, shadow on the right and bottom.
  new ResizeObserver(() => d.fit(panel.offsetWidth + 5, Math.ceil(panel.getBoundingClientRect().height) + 5)).observe(panel, { box: 'border-box' })
  panel.focus()
}
