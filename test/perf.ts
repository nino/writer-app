// Times every operation on every document, in a production build, and fails if one takes too long.
// Usage: pnpm perf [document] [--json file]
// On a slow or busy machine, PERF_SLACK=2 doubles all limits.
import { rmSync, writeFileSync } from 'fs'
import { availableParallelism, tmpdir } from 'os'
import path from 'path'
import type { Page } from 'playwright'
import { build } from 'vite'
import { documents, pasted } from './documents.ts'
import { launch } from './browser.ts'

/** The longest an operation may take, in ms. 16 is one frame, and 100 still feels immediate. */
const LIMITS: Record<string, number> = {
  'open the app': 900, 'open, all pages exact': 2500,
  'type at start': 16, 'type at middle': 16, 'type at end': 16, 'type, justified': 16, 'type in a box': 16,
  Return: 32, Backspace: 32, 'arrow right': 16, 'arrow down': 16, 'page down': 32, scroll: 16, 'jump across': 32, 'show and hide marks': 16,
  'open a box': 32, 'close a box': 32,
  'paste 15,000 words': 100, 'undo the paste': 50, 'select all and delete': 32, 'undo the deletion': 300,
  'change margins': 100, 'change margins, all pages exact': 2000, 'longest pause meanwhile': 100, 'change paper height only': 100, 'turn on justification': 100,
  'prepare printing': 3000,
}
/** Documents that may take longer. */
const EXCEPTIONS: Record<string, Record<string, number>> = {
  // 500,000 words, as much as five long novels.
  huge: { 'longest pause meanwhile': 200, 'change margins': 150, 'change paper height only': 150, 'turn on justification': 150 },
  // One line of 100,000 characters. Most of the time goes to CodeMirror and the browser, which redraw the part on screen as a whole.
  'one paragraph': { 'type at start': 60, 'type at middle': 60, 'type at end': 60, 'type, justified': 60, Backspace: 60, 'undo the paste': 120, 'paste 15,000 words': 150, 'turn on justification': 250 },
  // The longest of a few pauses, which varies between 50 and 140 ms from run to run.
  formatted: { 'longest pause meanwhile': 160 },
  // The browser lays out and decodes the pictures.
  images: { 'longest pause meanwhile': 250 },
  // All 20,000 lines are one paragraph, which markdown has to read as a whole.
  lines: { 'type at start': 60, 'type at middle': 60, 'type at end': 60, 'type, justified': 60, 'undo the paste': 80, 'paste 15,000 words': 150 },
}
const slack = Number(process.env.PERF_SLACK) || 1

const args = process.argv.slice(2)
const json = args.includes('--json') ? args.splice(args.indexOf('--json'), 2)[1] : null
const outDir = path.join(tmpdir(), `foolscap-perf-${process.pid}`)
await build({ mode: 'perf', logLevel: 'error', build: { outDir, emptyOutDir: true } })

export type Times = Record<string, { median: number; worst: number }>

/** Runs in the page. Each time covers the edit, the layout and the browser's own layout after it. */
async function measure(paste: string): Promise<Times> {
  const { view } = foolscap
  const out: Times = {}
  const settle = () => new Promise<void>(r => requestAnimationFrame(() => setTimeout(r)))
  const flush = () => { (view as unknown as { measure(): void }).measure(); document.body.getBoundingClientRect() }
  const run = async (name: string, times: number, op: (i: number) => void | Promise<void>, prepare?: (i: number) => void | Promise<void>) => {
    const all: number[] = []
    for (let i = 0; i < times; i++) {
      await prepare?.(i)
      await settle()
      const t = performance.now()
      await op(i)
      flush()
      all.push(performance.now() - t)
    }
    all.sort((a, b) => a - b)
    out[name] = { median: all[all.length >> 1], worst: all[all.length - 1] }
  }
  const key = (key: string, o: KeyboardEventInit = {}, el: Element = view.contentDOM) =>
    el.dispatchEvent(new KeyboardEvent('keydown', { key, code: key, keyCode: ({ Enter: 13, Backspace: 8, ArrowUp: 38, ArrowDown: 40, ArrowRight: 39, Escape: 27, PageDown: 34, End: 35, z: 90, a: 65 } as Record<string, number>)[key], bubbles: true, cancelable: true, ...o } as KeyboardEventInit))
  const length = () => view.state.doc.length
  const put = (pos: number) => { view.focus(); view.dispatch({ selection: { anchor: pos }, scrollIntoView: true }) }
  const type = (s: string) => {
    const { from, to } = view.state.selection.main
    view.dispatch({ changes: { from, to, insert: s }, selection: { anchor: from + s.length }, scrollIntoView: true, userEvent: 'input.type' })
  }
  // The middle of a word in a paragraph near a relative position.
  const prose = (at: number) => {
    const { doc } = view.state
    let line = doc.lineAt(Math.floor(doc.length * at))
    while (line.number < doc.lines && !/^[A-Z*][a-z]+ [a-z]/.test(line.text)) line = doc.line(line.number + 1)
    return line.from + Math.min(line.length - 1, 30)
  }

  for (const [name, at] of [['start', 0], ['middle', 0.5], ['end', 0.97]] as const) {
    put(prose(at)); await settle(); await settle()
    await run(`type at ${name}`, 25, () => type('a'))
  }
  put(prose(0.5)); await settle()
  await run('Return', 15, () => { key('Enter') })
  await run('Backspace', 15, () => { key('Backspace') })
  await run('arrow right', 25, () => { key('ArrowRight') })
  await run('arrow down', 40, () => { key('ArrowDown') })
  await run('page down', 12, () => { key('PageDown') })
  await run('scroll', 30, () => { view.scrollDOM.scrollTop += 500 })
  await run('jump across', 10, i => put(prose(i % 2 ? 0.1 : 0.85)))

  // Moving into and out of emphasis.
  const text = view.state.doc.toString(), em = text.indexOf('*', text.length >> 1)
  if (em > 0) {
    put(em + 2); await settle()
    await run('show and hide marks', 20, i => view.dispatch({ selection: { anchor: i % 2 ? em + 2 : Math.max(0, em - 200) } }))
  }

  if (document.querySelector('.box') || /^(<div|\||!\[)/m.test(text)) {
    const at = () => { const t = view.state.doc.toString(); return t.slice(t.length >> 1).search(/^(<div|\||!\[)/m) + (t.length >> 1) + 1 }
    await run('open a box', 8, async () => { put(at()); await Promise.resolve(); await Promise.resolve() }, async () => {
      const inner = document.querySelector('.source-box .cm-content'); if (inner) key('Escape', {}, inner)
      put(prose(0.45)); await settle()
    })
    const inner = document.querySelector<HTMLElement>('.source-box .cm-content')
    if (inner) {
      await run('type in a box', 15, async () => { document.execCommand('insertText', false, 'a'); await Promise.resolve() })
      await run('close a box', 1, () => { key('Escape', {}, inner) })
    }
  }

  put(prose(0.5)); await settle()
  await run('paste 15,000 words', 4, () => type(paste), i => { if (i) key('z', { ctrlKey: true }) })
  await run('undo the paste', 1, () => { key('z', { ctrlKey: true }) })
  await run('select all and delete', 3, () => {
    view.dispatch({ selection: { anchor: 0, head: length() } })
    view.dispatch({ changes: { from: 0, to: length() }, userEvent: 'delete' })
  }, i => { if (i) key('z', { ctrlKey: true }) })
  await run('undo the deletion', 1, () => { key('z', { ctrlKey: true }) })

  const set = async (id: string, value: string | boolean) => {
    const e = document.getElementById(id) as HTMLInputElement
    if (e.type === 'checkbox') e.checked = !!value; else e.value = String(value)
    const before = view.state.field(foolscap.layoutField)
    e.dispatchEvent(new Event('input', { bubbles: true }))
    while (view.state.field(foolscap.layoutField) === before) await new Promise(r => setTimeout(r))
  }
  const exact = async () => {
    // How long the page did not respond at worst, seen from a timer that should fire all the time.
    let worst = 0, last = performance.now()
    for (let l; (l = view.state.field(foolscap.layoutField)).pending || l.loose;) {
      await new Promise(r => setTimeout(r))
      const now = performance.now()
      worst = Math.max(worst, now - last)
      last = now
    }
    return worst
  }
  let pause = 0
  await run('change margins, all pages exact', 2, async i => { await set('marginX', String(30 - i)); pause = Math.max(pause, await exact()) })
  out['longest pause meanwhile'] = { median: pause, worst: pause }
  await run('change margins', 4, i => set('marginX', String(24 - i)))
  await run('change paper height only', 4, i => set('marginY', String(24 - i)))
  await run('turn on justification', 5, () => set('justify', true), () => set('justify', false))
  put(prose(0.5)); await settle()
  await run('type, justified', 15, () => type('a'))
  await run('prepare printing', 2, () => { dispatchEvent(new Event('beforeprint')) }, () => { dispatchEvent(new Event('afterprint')) })
  return out
}

async function open(doc: string, rows: boolean): Promise<{ page: Page; ms: number }> {
  const context = await (await launch()).newContext({ viewport: { width: rows ? 1800 : 1200, height: 1000 } })
  const page = await context.newPage()
  await page.route(/^https?:/, r => r.abort())
  page.on('pageerror', e => { console.log('page error: ' + e.message); process.exitCode = 1 })
  await page.addInitScript(({ t, rows }) => {
    localStorage['foolscap.settings'] = JSON.stringify({ justify: false, spread: rows })
    if (t.length < 4_000_000) localStorage['foolscap.draft'] = JSON.stringify({ name: 't.md', text: t, dirty: false, mtime: 0 })
  }, { t: doc, rows })
  await page.goto('file://' + path.join(outDir, 'index.html'))
  await page.waitForFunction(() => window.foolscap)
  const ms = await page.evaluate(() => new Promise<number>(r => requestAnimationFrame(() => setTimeout(() => r(performance.getEntriesByName('ready')[0]?.startTime ?? performance.now())))))
  return { page, ms }
}

const results: Record<string, Times> = {}
const names = Object.keys(documents).filter(n => !args[0] || n === args[0])
if (!names.length) throw new Error(`No such document. There are: ${Object.keys(documents).join(', ')}`)
const queue = [...names]
// Two at a time leaves enough of the processor to each for steady results.
await Promise.all(Array.from({ length: availableParallelism() >= 4 ? 2 : 1 }, async () => {
  for (let name; (name = queue.shift());) {
    const { page, ms } = await open(documents[name](), name === 'rows')
    const all = await page.evaluate(async () => {
      for (let l; (l = foolscap.view.state.field(foolscap.layoutField)).pending || l.loose;) await new Promise(r => setTimeout(r))
      return performance.now()
    })
    results[name] = { 'open the app': { median: ms, worst: ms }, 'open, all pages exact': { median: all, worst: all }, ...await page.evaluate(measure, pasted()) }
    await page.context().browser()!.close()
  }
}))
rmSync(outDir, { recursive: true, force: true })

const ops = [...new Set(Object.values(results).flatMap(r => Object.keys(r)))]
const tooSlow: string[] = []
const show = (name: string, op: string) => {
  const n = results[name][op]?.median
  if (n === undefined) return '–'
  const limit = (EXCEPTIONS[name]?.[op] ?? LIMITS[op] ?? NaN) * slack
  if (!(n <= limit)) tooSlow.push(`${name}, ${op}: ${n.toFixed(0)} ms, limit ${limit} ms`)
  return (n < 10 ? n.toFixed(1) : n.toFixed(0)) + (n <= limit ? '' : '!')
}
console.log('Median ms'.padEnd(32) + names.map(n => n.slice(0, 9).padStart(10)).join(''))
for (const op of ops) console.log(op.padEnd(32) + names.map(n => show(n, op).padStart(10)).join(''))
if (json) writeFileSync(json, JSON.stringify(results, null, 2))
console.log(tooSlow.length ? `\nToo slow:\n${tooSlow.join('\n')}` : '\nall within their limits')
if (tooSlow.length) process.exitCode = 1
