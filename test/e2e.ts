// Drives the app in Chromium. Usage: pnpm e2e  (starts its own dev server)
import { availableParallelism } from 'os'
import type { BrowserContextOptions, Page } from 'playwright'
import { createServer } from 'vite'
import type { Settings } from '../src/settings'
import { documents, responsive } from './documents.ts'
import { launch } from './browser.ts'

const server = await createServer({ server: { port: 5198 }, logLevel: 'error' })
await server.listen()
const browser = await launch()
let failed = 0
const only = process.argv[2]

// Tests are queued and run a few at a time, each in its own browser context.
const queue: { name: string; alone?: boolean; run(): Promise<void> }[] = []
type Test = (h: ReturnType<typeof tools>) => Promise<void>
function test(name: string, text: string | null, fn: Test, opts: { alone?: boolean; context?: BrowserContextOptions } = {}) {
  if (!only || name.includes(only)) queue.push({ name, alone: opts.alone, run: () => runTest(name, text, fn, opts.context) })
}
/** Shorthands for driving one page. */
function tools(page: Page) {
  const h = {
    page,
    put: (pos: number, head = pos): Promise<unknown> => page.evaluate(([a, b]) => { const v = foolscap.view; v.focus(); v.dispatch({ selection: { anchor: a, head: b }, scrollIntoView: true }) }, [pos, head]).then(() => h.tick()),
    at: (s: string) => page.evaluate(s => foolscap.view.state.doc.toString().indexOf(s), s),
    text: () => page.evaluate(() => foolscap.view.state.doc.toString()),
    head: () => page.evaluate(() => foolscap.view.state.selection.main.head),
    layout: () => page.evaluate(() => { const l = foolscap.view.state.field(foolscap.layoutField); return { breakPos: l.breakPos, endY: l.endY, units: l.units.map((u, i) => ({ kind: u.kind, n: u.n, h: u.h, from: l.starts[i], to: l.starts[i] + u.len })) } }),
    tick: () => page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 20))))),
    // The typeset lines of the visible text, with control characters removed.
    lines: () => page.evaluate(() => {
      const out = new Map<number, string>()
      const top0 = foolscap.view.contentDOM.getBoundingClientRect().top
      const w = document.createTreeWalker(foolscap.view.contentDOM, NodeFilter.SHOW_TEXT)
      const r = document.createRange()
      while (w.nextNode()) {
        const n = w.currentNode as Text
        if (n.parentElement!.closest('.control,.gap,.filler,.box,.bullet')) continue
        const line = n.parentElement!.closest('.cm-line'); if (!line) continue
        const lt = line.getBoundingClientRect().top - top0
        const lh = parseFloat(getComputedStyle(line).lineHeight), pad = parseFloat(getComputedStyle(line).paddingTop)
        for (let i = 0; i < n.length; i++) {
          r.setStart(n, i); r.setEnd(n, i + 1)
          const b = r.getBoundingClientRect(); if (!b.width) continue
          const y = Math.round(lt + pad + Math.floor((b.top + b.height / 2 - top0 - lt - pad) / lh) * lh)
          out.set(y, (out.get(y) ?? '') + n.data[i])
        }
      }
      return [...out].sort((a, b) => a[0] - b[0]).map(([y, s]) => `${y}: ${s.trimEnd()}`).join('\n')
    }),
    count: () => page.locator('#count').innerText(),
  }
  return h
}

/** Most tests use left-aligned, spaced paragraphs, which are simpler to check. Those on defaults say so. */
const PLAIN: Partial<Settings> = { font: 'serif', paragraphs: 'gap', justify: false, hyphens: 'none' }

async function runTest(name: string, text: string | null, fn: Test, opts: BrowserContextOptions = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1200, height: 900 }, ...opts })
  const page = await ctx.newPage()
  const errors: string[] = []
  page.on('pageerror', e => errors.push(e.message))
  page.on('console', m => { if (m.type() === 'error' && !/ERR_|Failed to load/.test(m.text())) errors.push(m.text()) })
  if (text !== null) await page.addInitScript(t => { if (!localStorage['foolscap.draft']) localStorage['foolscap.draft'] = JSON.stringify({ name: 't.md', text: t, dirty: false, mtime: 0 }) }, text)
  if (!name.includes('default')) await page.addInitScript(s => { if (!localStorage['foolscap.settings']) localStorage['foolscap.settings'] = s }, JSON.stringify(PLAIN))
  await page.goto('http://localhost:5198/')
  await page.waitForFunction(() => window.foolscap)
  const h = tools(page)
  try { await fn(h); if (errors.length) throw new Error('page errors: ' + errors.join(' | ')); console.log('ok   ' + name) }
  catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + (e as Error).message.slice(0, 1500)); await page.screenshot({ path: `test/shots/fail-${name.replace(/\W+/g, '-')}.png` }) }
  await ctx.close()
}
const eq = (a: unknown, b: unknown, what = '') => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${what}\n  got  ${JSON.stringify(a)}\n  want ${JSON.stringify(b)}`) }
function ok(v: unknown, what: string): asserts v { if (!v) throw new Error(what) }

const S = 'The quick *brown fox jumps over* the lazy dog, and **then it stops** to `look around`; a [link](https://example.com/a/rather/long/address) follows, naturally. '
const LONG = Array.from({ length: 60 }, (_, i) => (i % 9 === 0 ? `## Heading ${i}\n\n` : '') + `P${i} ` + S.repeat(1 + (i * 7) % 5).trim()).join('\n\n')

for (const font of ['times', 'serif', 'sans', 'courier']) {
  test(`sheets are exactly one page apart (${font})`, LONG, async h => {
    await h.page.evaluate(f => { const e = document.getElementById('font') as HTMLSelectElement; e.value = f; e.dispatchEvent(new Event('input', { bubbles: true })) }, font)
    await h.page.waitForTimeout(150)
    const l = await h.layout()
    ok(l.breakPos.length > 5, 'expected several pages')
    // Walk down the document; neighbouring gaps must be pageH + 28 apart wherever two are drawn.
    let seen = 0
    for (const p of l.breakPos) {
      await h.put(p)
      const ys = await h.page.evaluate(() => [...document.querySelectorAll('.gap-desk')].map(e => e.getBoundingClientRect().top))
      for (let i = 1; i < ys.length; i++) { eq(Math.round((ys[i] - ys[i - 1]) * 10) / 10, 1122 + 28, 'gap distance'); seen++ }
    }
    ok(seen > 3, 'saw too few gaps: ' + seen)
  })
}

test('typeset lines agree with the measured layout', LONG, async h => {
  const bad = await h.page.evaluate(async () => {
    const v = foolscap.view, bad = []
    for (let y = 0; y < v.scrollDOM.scrollHeight; y += 700) {
      v.scrollDOM.scrollTop = y
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
      const l = v.state.field(foolscap.layoutField)
      for (const el of v.contentDOM.querySelectorAll('.cm-line')) {
        const pos = v.posAtDOM(el), u = l.units[l.starts.indexOf(pos)]
        let hgt = el.getBoundingClientRect().height
        el.querySelectorAll('.gap').forEach(g => hgt -= g.getBoundingClientRect().height)
        const want = u.type === 'lines' ? u.n * u.lh + parseFloat(getComputedStyle(el).paddingTop) : u.h
        if (Math.abs(want - hgt) > 0.5) bad.push([u.kind, u.n, want, hgt, u.text.slice(0, 30)])
      }
    }
    return bad
  })
  eq(bad, [])
})

const setUp = async (h: ReturnType<typeof tools>, o: Partial<Settings>) => { await h.page.evaluate(o => { for (const [k, v] of Object.entries(o)) { const e = document.getElementById(k) as HTMLInputElement; if (e.type === 'checkbox') e.checked = !!v; else e.value = String(v); e.dispatchEvent(new Event('input', { bubbles: true })) } }, o); await h.page.waitForTimeout(200) }

test('justified lines end at the margin, and words stay put when markers show', LONG, async h => {
  await setUp(h, { justify: true, paragraphs: 'indent' })
  const edges = () => h.page.evaluate(() => {
    const v = foolscap.view, out: number[] = []
    const right = v.contentDOM.getBoundingClientRect().right - 94
    for (const el of v.contentDOM.querySelectorAll('.u-p')) {
      const rows = new Map<number, number>(), r = document.createRange(), w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
      while (w.nextNode()) { const n = w.currentNode as Text; if (n.parentElement!.closest('.gap')) continue
        for (let i = 0; i < n.length; i++) { if (/\s/.test(n.data[i])) continue
          r.setStart(n, i); r.setEnd(n, i + 1); const b = r.getBoundingClientRect(); const y = Math.round((b.top + b.height / 2) / 12); const k = rows.has(y) ? y : rows.has(y - 1) ? y - 1 : y
          rows.set(k, Math.max(rows.get(k) ?? -1e9, b.right)) } }
      const e = [...rows].sort((a, b) => a[0] - b[0]).map(x => x[1] - right)
      out.push(...e.slice(0, -1))
    }
    return out
  })
  await h.put(0)
  const e = await edges()
  ok(e.length > 15 && e.every(x => Math.abs(x) < 1), 'ragged: ' + e.filter(x => Math.abs(x) >= 1).slice(0, 5))
  const word = () => h.page.evaluate(() => { const e = [...document.querySelectorAll('.t-strong')][1], r = document.createRange(), p = e.closest('.cm-line')!.firstChild!; r.selectNodeContents(p.nodeType === 3 ? p : p.firstChild!); return r.getBoundingClientRect().x })
  const before = await word(), { breakPos } = await h.layout()
  const doc = await h.text()
  await h.put(doc.indexOf('then it', doc.indexOf('then it') + 1)); eq(await word(), before)
  eq((await h.layout()).breakPos, breakPos)
  // Sheets still line up, including where an indented paragraph is split.
  for (const p of breakPos) {
    await h.put(p)
    const ys = await h.page.evaluate(() => [...document.querySelectorAll('.gap-desk')].map(e => e.getBoundingClientRect().top))
    for (let i = 1; i < ys.length; i++) eq(Math.round(ys[i] - ys[i - 1]), 1150)
  }
  await h.page.evaluate(() => dispatchEvent(new Event('beforeprint')))
  await h.page.emulateMedia({ media: 'print' })
  const hs = await h.page.evaluate(() => [...document.querySelectorAll('.sheet .typo')].map(e => e.getBoundingClientRect().height))
  eq(hs.length, breakPos.length + 1); ok(Math.max(...hs) <= 1122 - 188 + 13, 'print overflow ' + Math.max(...hs))
})

test('first-line indent skips the opening paragraph and removes the gap', '# H\n\nfirst para\n\nsecond para\nsame para\n\n- list\n\nafter list\n\nlast', async h => {
  await setUp(h, { paragraphs: 'indent' })
  const x = await h.page.evaluate(() => [...document.querySelectorAll('.u-p')].map(e => { const w = document.createTreeWalker(e, NodeFilter.SHOW_TEXT); let n: Text; do n = w.nextNode() as Text; while (n.parentElement!.closest('.bullet')); const r = document.createRange(); r.setStart(n, 0); r.setEnd(n, 1); return [n.data, Math.round(r.getBoundingClientRect().left - e.getBoundingClientRect().left)] }))
  eq(x, [['first para', 0], ['second para', 24], ['same para', 0], ['list', 27], ['after list', 0], ['last', 24]])
  eq((await h.layout()).units.filter(u => u.kind === 'sep').map(u => u.h), [12, 0, 12, 12, 0])
})

test('revealing control characters moves no other line', LONG, async h => {
  const targets = ['brown', 'then it', 'look', 'link](', 'example.com']
  const doc = await h.text()
  const { breakPos } = await h.layout()
  for (const para of ['P3 ', 'P4 ', 'P13 ']) {
    const start = doc.indexOf(para)
    await h.put(start + 1)
    const before = await h.lines()
    for (const t of targets) {
      for (let p = doc.indexOf(t, start), k = 0; k < 2 && p > 0; p = doc.indexOf(t, p + 1), k++) {
        await h.put(p + 1)
        ok(await h.page.locator('.control').count() > 0, 'nothing revealed at ' + t)
        await h.put(p + 1)
        eq((await h.lines()).split('\n').filter(x => before.includes(x.split(': ')[1])).filter(x => !before.split('\n').includes(x)), [], `lines moved at ${para}${t}`)
        eq((await h.layout()).breakPos, breakPos)
      }
    }
  }
})

test('justified text is broken into lines as a whole', 'It began one day. ' + S.repeat(8), async h => {
  await setUp(h, { justify: true })
  await h.put(1)
  const info = () => h.page.evaluate(() => { const { n, breaks, spacing } = foolscap.view.state.field(foolscap.layoutField).units[0].info!; return { n, breaks, spacing } })
  const a = await info()
  eq([a.breaks!.length, a.spacing!.length], [a.n - 1, a.n])
  ok(a.spacing!.some(s => s < 0), 'some line is shrunk')
  ok(Math.max(...a.spacing!) < 3, 'no line is very loose')
  // Every line ends at the margin, with styled words and shrunk lines among them.
  const off = await h.page.evaluate(() => {
    const el = document.querySelector('.cm-line.u-p')!, right = el.getBoundingClientRect().right
    const rows = new Map<number, number>(), r = document.createRange(), w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    while (w.nextNode()) { const n = w.currentNode as Text
      for (let i = 0; i < n.length; i++) { if (/\s/.test(n.data[i])) continue
        r.setStart(n, i); r.setEnd(n, i + 1); const b = r.getBoundingClientRect(), y = Math.floor((b.top + b.height / 2 - el.getBoundingClientRect().top) / 24); rows.set(y, Math.max(rows.get(y) ?? 0, b.right)) } }
    return [...rows].sort((a, b) => a[0] - b[0]).map(x => x[1] - right).slice(0, -1)
  })
  eq(off.length, a.n - 1, 'lines')
  ok(off.every(x => Math.abs(x) < 0.5), 'ragged: ' + off)
})

for (const pages of ['short', 'long']) test(`zooming keeps the text in the middle in place (${pages})`, pages === 'short' ? LONG : documents.novel(), async h => {
  await h.page.evaluate(() => { const s = foolscap.view.scrollDOM; s.scrollTop = s.scrollHeight / 2; foolscap.settle() }); await h.page.waitForTimeout(200)
  const mid = () => h.page.evaluate(() => { const v = foolscap.view, r = v.scrollDOM.getBoundingClientRect(), c = v.contentDOM.getBoundingClientRect(); return v.posAtCoords({ x: c.left + c.width / 2, y: r.top + r.height / 2 }, false) })
  const y = (pos: number) => h.page.evaluate(p => foolscap.view.coordsAtPos(p)?.top ?? NaN, pos)
  const pos = await mid(), at = await y(pos), { breakPos } = await h.layout()
  const slide = async (v: number) => { await h.page.evaluate(v => { const e = document.getElementById('zoom') as HTMLInputElement; e.value = String(v); e.dispatchEvent(new Event('input')) }, v); await h.tick(); await h.page.waitForTimeout(150) }
  for (const v of [0.3, 0.6, 1, 0.2, -0.5, -1, 0.04]) {
    await slide(v)
    const now = await y(pos)
    ok(Math.abs(now - at) < 3, `at ${v}: moved from ${at} to ${now}`)
  }
  eq(await h.page.locator('#percent').innerText(), '100%', 'snaps to 100%')
  await h.page.locator('#zoom-in').click(); eq(await h.page.locator('#percent').innerText(), '110%')
  await h.page.locator('#fit').click(); eq(await h.page.locator('#percent').innerText(), '100%')
  eq((await h.layout()).breakPos, breakPos, 'page breaks')
  const s = await h.page.evaluate(() => [document.getElementById('desk')!.getBoundingClientRect().bottom, document.getElementById('status')!.getBoundingClientRect().top, document.getElementById('status')!.getBoundingClientRect().bottom - innerHeight])
  eq([s[0] - s[1], s[2]], [0, 0], 'the bar is below the desk')
})

for (const [pages, text] of [['long', documents.novel()], ['one paragraph', documents['one paragraph']()]] as const) test(`resizing the window with Fit keeps the text in place and draws all of it (${pages}, default)`, text, async h => {
  await h.page.evaluate(() => foolscap.settle())
  await h.put(Math.round(text.length * 0.95)); await h.page.waitForTimeout(200)
  // After every frame: how far the text at the top of the window is from there, in pixels of the page, or what is wrong with it.
  await h.page.evaluate(() => {
    const v = foolscap.view, s = v.scrollDOM, frames: [number, number | string][] = (window as any).frames = [], after = new MessageChannel()
    const lines = () => [...v.contentDOM.querySelectorAll('.cm-line')], box = (e: Element) => e.getBoundingClientRect()
    const first = lines().find(e => e.textContent!.length > 30 && box(e).bottom > box(s).top)!.textContent!.slice(0, 60)
    after.port1.onmessage = () => {
      const top = box(s).top, line = lines().find(e => e.textContent!.startsWith(first))
      const blank = [...v.contentDOM.querySelectorAll('.cm-gap')].some(e => box(e).bottom > top + 1 && box(e).top < box(s).bottom - 1)
      const scale = new DOMMatrix(getComputedStyle(document.getElementById('scaler')!).transform).a
      frames.push([innerWidth, blank ? 'not drawn' : line ? Math.round((box(line).top - top) / scale) : 'other text'])
    }
    const frame = () => { after.port2.postMessage(0); requestAnimationFrame(frame) }
    frame()
  })
  // First in steps too small for the editor to notice, then in large ones.
  for (const w of [850, ...Array.from({ length: 30 }, (_, i) => 836 - 2 * i), 700, 420, 1100, 420, 560, 700, 834, 832]) { await h.page.setViewportSize({ width: w, height: 900 }); await h.tick() }
  const frames = await h.page.evaluate(() => (window as any).frames as [number, number | string][])
  ok(frames.length > 30, 'enough frames: ' + frames.length)
  const wrong = frames.filter(([, y]) => typeof y === 'string' || Math.abs(y - +frames[0][1]) > 1)
  eq(wrong.slice(0, 20), [], `${wrong.length} of ${frames.length} frames, other than ${frames[0]}`)
  // Another text in the same window starts with the scale there is, although it is almost 1.
  await h.page.locator('#new').click(); await h.tick()
  const [real, known] = await h.page.evaluate(() => [new DOMMatrix(getComputedStyle(document.getElementById('scaler')!).transform).a, foolscap.view.scaleY])
  ok(real > 0.996 && real < 1 && Math.abs(real - known) < 1e-6 && await h.text() === '', `scale of a new text: ${known}, not ${real}`)
})

test('a window without any width does not spoil the heights', documents.novel(), async h => {
  await h.put(await h.at('Chapter 5')); await h.page.waitForTimeout(200)
  const state = () => h.page.evaluate(() => { const v = foolscap.view; return [v.scrollDOM.scrollTop, Math.round(v.contentHeight), v.scaleY] })
  const was = await state(), desk = (css: string) => h.page.evaluate(css => { document.getElementById('desk')!.style.cssText = css }, css)
  for (const css of ['display:none', 'flex:none;width:16px', '']) { await desk(css); await h.tick() }
  eq((await state()).slice(1), was.slice(1), 'scale and height of all pages')
})

test('pages have an outline and a sharp shadow, and the toolbar covers what is behind it', LONG, async h => {
  const s = await h.page.evaluate(() => {
    const css = getComputedStyle(foolscap.view.contentDOM), bar = document.getElementById('bar')!
    return { shadow: css.boxShadow, bar: getComputedStyle(bar).backgroundColor, below: bar.getBoundingClientRect().bottom === document.getElementById('desk')!.getBoundingClientRect().top }
  })
  eq(s.shadow, 'rgb(0, 0, 0) 0px 0px 0px 1px, rgb(0, 0, 0) 3px 3px 0px 1px')
  ok(!/rgba|\//.test(s.bar) && s.below, JSON.stringify(s))
})

test('a right click changes nothing, and Ctrl-click on a Mac is one', 'some words\n\n- [ ] task\n\n[link](https://files.example/)', async h => {
  await h.page.locator('.task').first().click({ button: 'right' })
  ok((await h.text()).includes('[ ]'), 'the task is still open')
  const press = (sel: string | null, mac: boolean) => h.page.evaluate(([sel, mac]) => {
    Object.defineProperty(navigator, 'platform', { value: mac ? 'MacIntel' : 'Linux', configurable: true })
    const opened: unknown[] = [], v = foolscap.view
    window.open = u => { opened.push(u); return null }
    v.dispatch({ selection: { anchor: 0, head: 4 } })
    const c = v.coordsAtPos(7)!, at = sel ? {} : { clientX: c.left, clientY: (c.top + c.bottom) / 2 }
    ;(sel ? document.querySelector(sel as string)! : v.contentDOM.querySelector('.u-p')!).dispatchEvent(new MouseEvent('mousedown', { button: 0, ctrlKey: true, bubbles: true, cancelable: true, ...at }))
    dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
    document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
    return [opened.length, v.state.selection.main.to]
  }, [sel, mac] as const)
  eq(await press(null, true), [0, 4], 'the selection stays')
  eq(await press('[data-href]', true), [0, 4], 'the link stays closed')
  eq((await press('[data-href]', false))[0], 1, 'elsewhere it opens')
})

test('the outline follows the text and leads to it', '---\ntitle: No heading\n---\n\n# One *two* [three](http://x.y) `four`[^n] ##\n\ntext\n\n<h2 id="x">In <b>HTML</b> &amp; more</h2>\n\nTwo lines\nof it\n---\n\n```\n# not this\n```\n\n' + LONG + '\n\n### Last\n\nend\n\n[^n]: A note.', async h => {
  const rows = () => h.page.evaluate(() => [...document.querySelectorAll('#outline-list > div')].map(r => [...r.children].map(c => c.textContent)))
  const marked = () => h.page.locator('#outline-list [aria-selected=true] > :first-child').allInnerTexts()
  const wait = () => h.page.waitForTimeout(150)
  await h.put(await h.at('text')); await h.page.locator('#outline-button').click(); await wait()
  await h.page.evaluate(() => foolscap.settle()); await wait()
  const all = await rows()
  eq(all.slice(0, 5).map(r => r[0]), ['One two three four', 'In HTML & more', 'Two lines of it', 'Heading 0', 'Heading 9'])
  eq([all.length, all[0][1], all.at(-1)![0]], [11, '1', 'Last'])
  eq(await marked(), ['One two three four'])
  ok(await h.page.evaluate(() => foolscap.view.hasFocus), 'the cursor stays in the text')
  // The page numbers are those of the text.
  const page = await h.page.evaluate(() => { const l = foolscap.view.state.field(foolscap.layoutField), p = foolscap.view.state.doc.toString().indexOf('Heading 45'); return String(l.breakPos.filter(b => b <= p).length + 1) })
  eq(all.find(r => r[0] === 'Heading 45')![1], page)
  // Going there.
  await h.page.getByRole('option', { name: 'Heading 45' }).click(); await wait()
  eq(await h.head(), await h.at('Heading 45'))
  const top = await h.page.evaluate(() => { const v = foolscap.view; return v.coordsAtPos(v.state.selection.main.head)!.top - v.scrollDOM.getBoundingClientRect().top })
  ok(top > 0 && top < 80, 'near the top: ' + top)
  await h.page.keyboard.type('New '); await wait()
  eq(await marked(), ['New Heading 45'])
  await h.page.locator('#outline-list').focus()
  await h.page.keyboard.press('ArrowDown'); await h.page.keyboard.press('ArrowDown'); await wait()
  eq([await marked(), await h.head()], [['Last'], await h.at('Last')])
  await h.page.keyboard.press('Home'); await h.page.keyboard.press('Enter'); await h.page.keyboard.type('Q')
  ok((await h.text()).includes('# QOne'), 'typing goes on in the text')
  await h.put(0); await wait(); eq(await marked(), [])
  await h.page.locator('#close-outline').click()
  eq(await h.page.locator('#outline-button').getAttribute('aria-pressed'), 'false')
})

test('up and down keep their column past shorter lines', 'one two three four five six\n\nab\n\n' + S.repeat(4) + '\n\none two three four five six', async h => {
  const k = h.page.keyboard, x = () => h.page.evaluate(() => { const v = foolscap.view; return v.coordsAtPos(v.state.selection.main.head)!.left })
  await h.put(19)
  const start = await x()
  await k.press('ArrowDown'); ok(await x() < start - 50, 'at the end of the short line')
  for (let i = 0; i < 6; i++) { await k.press('ArrowDown'); ok(Math.abs(await x() - start) < 40, `down ${i}`) }
  for (let i = 0; i < 7; i++) await k.press('ArrowUp')
  eq(await h.head(), 19)
})

test('a revealed line may pass the margin, and wraps again after', S.repeat(4), async h => {
  const width = () => h.page.evaluate(() => { const r = document.createRange(); r.selectNodeContents(document.querySelector('.cm-line')!); return r.getBoundingClientRect().right - document.querySelector('.cm-line')!.getBoundingClientRect().right })
  // A space at the end of a line may stand past the margin.
  await h.put(1); ok(await width() < 5, 'text fits while nothing is revealed')
  await h.put(await h.at('link](') + 1); ok(await width() > 20, 'link line should be overfull')
  await h.put(1); ok(await width() < 5, 'back to normal')
})

test('style buttons: every combination ends in valid markdown', 'x', async h => {
  // [ and ] show the selection; one | is a cursor.
  const cases: [string, string, string][] = [
    ['a [b c] d', 'bold', 'a **[b c]** d'],
    ['a **[b c]** d', 'bold', 'a [b c] d'],
    ['a **[b c]** d', 'italic', 'a ***[b c]*** d'],
    ['a ***[b c]*** d', 'italic', 'a **[b c]** d'],
    ['a ***[b c]*** d', 'bold', 'a *[b c]* d'],
    ['a [b c ]d', 'strike', 'a ~~[b c~~ ]d'],
    ['**one [two] three**', 'bold', '**one** [two] **three**'],
    ['**[one] two**', 'bold', '[one] **two**'],
    ['a [b **c] d**', 'bold', 'a **[b c] d**'],
    ['[a **b** c]', 'bold', '**[a b c]**'],
    ['[a *b] c*', 'bold', '**[a** ***b]** c*'],
    ['see [a [link](http://x.y)] now', 'strike', 'see ~~[a [link](http://x.y)]~~ now'],
    ['see [`code`] now', 'bold', 'see **[`code`]** now'],
    ['a wo|rd b', 'italic', 'a *wo|rd* b'],
    ['a *wo|rd* b', 'italic', 'a wo|rd b'],
    ['a **word|** b', 'bold', 'a **word**| b'],
    ['one [two\n\n- three\n- four] five', 'bold', 'one **[two**\n\n- **three**\n- **four]** five'],
    ['one **[two**\n\n- **three**\n- **four]** five', 'bold', 'one [two\n\n- three\n- four] five'],
    ['# [Title]', 'italic', '# *[Title]*'],
  ]
  const out = await h.page.evaluate(cases => cases.map(([before, style]) => {
    const v = foolscap.view
    // The outermost brackets mark the selection.
    let a = before.indexOf(before.includes('|') ? '|' : '['), b = before.includes('|') ? a : before.lastIndexOf(']') - 1
    const text = before.includes('|') ? before.replace('|', '') : before.slice(0, a) + before.slice(a + 1, b + 1) + before.slice(b + 2)
    v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: text } }); v.dispatch({ selection: { anchor: a, head: b } })
    const pressed = () => document.getElementById(style)!.getAttribute('aria-pressed')
    const was = pressed()
    document.getElementById(style)!.click()
    const s = v.state.selection.main, t = v.state.doc.toString()
    return [s.empty ? t.slice(0, s.from) + '|' + t.slice(s.from) : t.slice(0, s.from) + '[' + t.slice(s.from, s.to) + ']' + t.slice(s.to), was, pressed()]
  }), cases)
  const wrong = cases.flatMap(([before, style, want], i) => out[i][0] === want && (before.includes('|') || out[i][1] !== out[i][2]) ? [] : [`${style} ${JSON.stringify(before)}: ${JSON.stringify(out[i])}, not ${JSON.stringify(want)}`])
  ok(!wrong.length, wrong.join('\n     '))
})

test('heading, quotation and code buttons', 'x', async h => {
  const cases: [string, string, string, string?][] = [
    ['on|e', 'h1', '# on|e'],
    ['# on|e', 'h1', 'on|e'],
    ['# on|e', 'h2', '## on|e'],
    ['- [x] on|e', 'h3', '### on|e'],
    ['> on|e', 'h2', '> ## on|e'],
    ['one\n|===\n\ntwo', 'h1', 'one\n|===\n\ntwo'],
    ['on|e\n===\n\ntwo', 'h1', 'on|e\n\ntwo'],
    ['on|e\n===\n\ntwo', 'h2', '## on|e\n\ntwo'],
    ['o[ne\n\ntw]o', 'h2', '## o[ne\n\n## tw]o'],
    ['a\nb|\n\nc', 'quote', '> a\n> b|\n\nc'],
    ['> a\n> b|\n\nc', 'quote', 'a\nb|\n\nc'],
    ['a[a\n\nb]b', 'quote', '> a[a\n>\n> b]b'],
    ['> a[a\n>\n> b]b', 'quote', 'a[a\n\nb]b'],
    ['a\nb|\n\nc', 'codeblock', '```\na\nb|\n```\n\nc'],
    ['```js\na\n\nb|\n```\n\nc', 'codeblock', 'a\n\nb|\n\nc'],
    ['> a|b', 'codeblock', '> ```\n> a|b\n> ```'],
    ['> ```\n> a|b\n> ```', 'codeblock', '> a|b'],
    ['a\n\n```\nx|\n\ny\n```\n\nb', 'quote', 'a\n\n> ```\n> x|\n>\n> y\n> ```\n\nb'],
    ['    a|b', 'codeblock', 'a|b'],
    ['one [two] three', 'code', 'one `[two]` three'],
    ['one `[two]` three', 'code', 'one [two] three'],
    ['one [**two** and *three*] four', 'code', 'one `[two and three]` four'],
    ['one **[two]** three', 'code', 'one **`[two]`** three'],
    ['one `tw|o` three', 'code', 'one tw|o three'],
    ['|', 'codeblock', '```\n|\n```'],
    ['```\n|\n```', 'codeblock', '|'],
  ]
  const out = await h.page.evaluate(cases => cases.map(([before, id]) => {
    const v = foolscap.view, bar = before.includes('|')
    const a = before.indexOf(bar ? '|' : before.includes('[x]') ? '|' : '['), b = bar ? a : before.lastIndexOf(']') - 1
    const text = bar ? before.replace('|', '') : before.slice(0, a) + before.slice(a + 1, b + 1) + before.slice(b + 2)
    v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: text } }); v.dispatch({ selection: { anchor: a, head: b } })
    document.getElementById(id)!.click()
    const s = v.state.selection.main, t = v.state.doc.toString()
    return s.empty ? t.slice(0, s.from) + '|' + t.slice(s.from) : t.slice(0, s.from) + '[' + t.slice(s.from, s.to) + ']' + t.slice(s.to)
  }), cases)
  const wrong = cases.flatMap(([before, id, want], i) => out[i] === want ? [] : [`${id} ${JSON.stringify(before)}: ${JSON.stringify(out[i])}, not ${JSON.stringify(want)}`])
  ok(!wrong.length, wrong.join('\n     '))
})

test('long words are hyphenated in justified text', ('Nevertheless, *extraordinarily* complicated circumstances, undoubtedly characteristic of internationally **representative** organisations, notwithstanding `incomprehensibilities`. ').repeat(60), async h => {
  await setUp(h, { justify: true, hyphens: 'en-gb' }); await h.page.evaluate(() => foolscap.settle())
  await h.put(1)
  const r = await h.page.evaluate(() => {
    const l = foolscap.view.state.field(foolscap.layoutField), u = l.units[0], { breaks, hyphens } = u.info!
    const el = document.querySelector('.cm-line.u-p')!, right = el.getBoundingClientRect().right
    const ends = [...el.querySelectorAll('.hyphen, .hyphen-after')].map(e => { const r = document.createRange(); r.selectNode(e); return Math.max(...[...e.getClientRects()].map(r => r.right)) - right })
    return { breaks: breaks!, hyphens: hyphens!, ends, pages: l.breakPos, text: u.text }
  })
  ok(r.hyphens.length > 5, 'hyphens: ' + r.hyphens.length)
  ok(r.hyphens.every(p => /\p{L}{2}$/u.test(r.text.slice(0, p)) && /^\p{L}{3}/u.test(r.text.slice(p))), 'inside words')
  const code = [...r.text.matchAll(/`[^`]*`/g)].map(m => [m.index, m.index + m[0].length])
  ok(r.hyphens.every(p => !code.some(([a, b]) => p > a && p < b)), 'not in code')
  ok(r.ends.length > 5 && r.ends.every(x => Math.abs(x) < 0.6), 'hyphens end at the margin: ' + r.ends)
  eq(await h.text(), r.text, 'the text has no hyphens added')
  // Paper shows the same ones.
  await h.page.evaluate(() => dispatchEvent(new Event('beforeprint')))
  eq(await h.page.locator('#paper-out .hyphen').count(), r.hyphens.length, 'printed')
  // The cursor passes the break like any other place in the word, and typing there changes nothing else.
  const at = r.hyphens.find(p => p < r.pages[0] && !/[*`]/.test(r.text.slice(p - 4, p + 4)))!
  const head = () => h.page.evaluate(() => foolscap.view.state.selection.main.head)
  await h.put(at - 1)
  const places: number[] = []
  for (const key of ['ArrowRight', 'ArrowRight', 'ArrowLeft', 'ArrowLeft']) { await h.page.keyboard.press(key); places.push(await head() - at) }
  eq(places, [0, 1, 0, -1], 'arrow keys')
  await h.page.keyboard.press('End'); eq(await head(), at, 'End')
  await h.page.keyboard.type('x'); eq(await h.text(), r.text.slice(0, at) + 'x' + r.text.slice(at), 'typed at the break')
  await h.page.keyboard.press('Backspace'); eq(await h.text(), r.text, 'deleted at the break')
  await setUp(h, { hyphens: 'none' }); await h.page.evaluate(() => foolscap.settle())
  eq(await h.page.evaluate(() => foolscap.view.state.field(foolscap.layoutField).units[0].info!.hyphens), [], 'off')
})

test('the page setup window moves, and stays open while writing', LONG, async h => {
  const box = () => h.page.locator('#panel').boundingBox().then(b => b!)
  await h.page.locator('#setup').click()
  const a = await box()
  await h.page.mouse.move(a.x + 80, a.y + 14); await h.page.mouse.down(); await h.page.mouse.move(a.x + 180, a.y + 114, { steps: 4 }); await h.page.mouse.up()
  const b = await box(); eq([Math.round(b.x - a.x), Math.round(b.y - a.y)], [100, 100])
  await h.page.mouse.move(b.x + 80, b.y + 14); await h.page.mouse.down(); await h.page.mouse.move(-900, -900); await h.page.mouse.up()
  const c = await box(); ok(c.x + c.width >= 60 && c.y >= 0, 'still within reach')
  await h.put(3); ok(await h.page.locator('#panel').isVisible(), 'still open')
  // Pressing its button does not change its size.
  await h.page.locator('#setup').click(); await h.page.locator('#setup').click()
  const close = h.page.locator('#close-setup'), size = async () => { const b = (await close.boundingBox())!; return [b.width, b.height] }
  await h.page.evaluate(() => { document.getElementById('panel')!.style.left = '300px' })
  const normal = await size(); await close.hover(); await h.page.mouse.down(); eq(await size(), normal, 'close button while pressed'); await h.page.mouse.up()
  ok(!await h.page.locator('#panel').isVisible(), 'closed')
})

const WIDE = { context: { viewport: { width: 1800, height: 1000 } } }
const ROWS = LONG.replace('P5 ', '<div style="height:200px">tall</div>\n\nP5 ').replace('P30 ', '![](x.png)\n\nP30[^n] ') + '\n\n' + S.repeat(60) + '\n\nEnd.\n\n[^n]: A note.'
test('pages side by side: the same pages, and every place in the text can be reached', ROWS, async h => {
  const k = h.page.keyboard, spread = async (on: boolean) => { await h.page.locator('#setup').click(); await h.page.locator('#spread').setChecked(on); await h.page.locator('#done').click(); await h.tick() }
  await h.page.evaluate(() => foolscap.settle())
  const { breakPos } = await h.layout()
  ok(breakPos.length >= 5, 'enough pages')
  await spread(true)
  eq((await h.layout()).breakPos, breakPos, 'breaks')
  const n = breakPos.length + 1, pages = h.page.locator('.sheets > div')
  eq(await pages.count(), n)
  const [a, b, c] = await Promise.all([0, 1, 2].map(async i => (await pages.nth(i).boundingBox())!))
  ok(a.y === b.y && b.x > a.x + a.width && c.y > a.y + a.height && c.x === a.x, 'two in a row')
  // Marks at the top of a page, such as the "## " of a heading, are hidden, so the first letter may come after them.
  const text = await h.text()
  // The numbers and the first line of each page are where they belong on its sheet.
  for (let i = 0; i < n; i++) {
    if (i) await h.page.evaluate(p => { const v = foolscap.view; v.dispatch({ effects: (v.constructor as typeof import('@codemirror/view').EditorView).scrollIntoView(p, { y: 'center' }) }) }, breakPos[i - 1])
    await h.tick()
    const r = await h.page.evaluate(([i, from]) => {
      const sheet = document.querySelectorAll('.sheets > div')[i].getBoundingClientRect(), v = foolscap.view
      const foot = [...document.querySelectorAll('.gap-foot')].find(e => e.textContent === String(i + 1))?.getBoundingClientRect()
      const at = v.coordsAtPos(from, 1), hit = at && v.posAtCoords({ x: at.left + 1, y: (at.top + at.bottom) / 2 })
      return { foot: foot && [Math.round(sheet.bottom - foot.bottom), Math.round(foot.left + foot.width / 2 - sheet.left - sheet.width / 2)], top: at && at.top - sheet.top, left: at && at.left - sheet.left, hit }
    }, [i, i ? breakPos[i - 1] : 0])
    if (r.foot) ok(r.foot[0] > 20 && r.foot[0] < 70 && Math.abs(r.foot[1]) < 2, `number of page ${i + 1}: ${r.foot}`)
    if (i) ok(r.top! > 90 && r.top! < 125 && r.left! > 90 && r.left! < 300 && r.hit! >= breakPos[i - 1] && /^[#*`[ ]*$/.test(text.slice(breakPos[i - 1], r.hit!)), `top of page ${i + 1}: ${JSON.stringify(r)}`)
  }
  // Down through all lines and back up, always in view, as in one column.
  const walk = async (key: string) => {
    const at: number[] = []
    for (;;) {
      await k.press(key)
      const [p, seen] = await h.page.evaluate(() => { const v = foolscap.view, p = v.state.selection.main.head, c = v.coordsAtPos(p), s = v.scrollDOM.getBoundingClientRect(); return [p, !c || (c.top >= s.top - 1 && c.bottom <= s.bottom + 1)] as const })
      ok(seen, `${key} left the view at ${p}`)
      if (p === at.at(-1)) return at
      at.push(p)
      if (await h.page.locator('.source-box').count()) await k.press('Escape')
      ok(at.length < 600, 'going in circles at ' + p)
    }
  }
  await h.put(0)
  const down = await walk('ArrowDown')
  ok(down.every((p, i) => !i || p > down[i - 1]) && down.length > 150, 'down: ' + down)
  await spread(false)
  eq(await h.page.locator('.sheets').count(), 0)
  eq((await h.layout()).breakPos, breakPos, 'breaks')
  await h.put(0)
  eq(await walk('ArrowDown'), down, 'the same steps as in one column')
}, WIDE)

test('pages side by side: selecting, typing and boxes', ROWS, async h => {
  const k = h.page.keyboard
  await h.page.locator('#setup').click(); await h.page.locator('#spread').check(); await h.page.locator('#done').click()
  await h.page.evaluate(() => foolscap.settle())
  const { breakPos } = await h.layout()
  const xy = (p: number) => h.page.evaluate(p => { const c = foolscap.view.coordsAtPos(p, 1)!; return [c.left + 1, (c.top + c.bottom) / 2] as const }, p)
  // From the first page to the second, whose top is next to it.
  const from = await h.at('P1 '), to = breakPos[0] + 12, a = await xy(from), b = await xy(to)
  ok(b[0] > 900 && b[1] < 300, 'on the right')
  await h.page.mouse.move(...a); await h.page.mouse.down(); await h.page.mouse.move(...b, { steps: 4 }); await h.page.mouse.up()
  eq(await h.page.evaluate(() => { const { anchor, head } = foolscap.view.state.selection.main; return [anchor, head] }), [from, to])
  // Control characters may show at the end of the selection by now, and have moved the text there.
  await h.page.mouse.click(...await xy(to)); await k.type('xyz')
  eq((await h.text()).slice(to, to + 3), 'xyz')
  // A box opens over its place on the second or a later page.
  await h.put(await h.at('P30')); await h.tick()
  const box = h.page.locator('.box').last(), place = (await box.boundingBox())!
  await box.click()
  const open = (await h.page.locator('.source-box').boundingBox())!
  ok(Math.abs(open.y - place.y) < 40 && Math.abs(open.x - place.x) < 40, JSON.stringify([open, place]))
  await k.press('Escape')
  // A narrower window has one column, at the same page.
  const page = () => h.page.evaluate(() => { const v = foolscap.view, s = v.scrollDOM.getBoundingClientRect(), p = v.posAtCoords({ x: s.left + 250, y: s.top + 100 }, false)!; return foolscap.view.state.field(foolscap.layoutField).breakPos.filter(b => b <= p).length })
  const before = await page()
  await h.page.setViewportSize({ width: 1000, height: 1000 }); await h.tick()
  eq(await h.page.locator('.sheets').count(), 0); eq(await page(), before)
  await h.page.setViewportSize({ width: 2700, height: 1000 }); await h.tick()
  ok(await h.page.evaluate(() => { const [a, , c] = [...document.querySelectorAll('.sheets > div')].map(e => e.getBoundingClientRect()); return a.top === c.top }), 'three in a row')
}, WIDE)

test('the list of a menu matches the rest, and the interface cannot be selected', LONG, async h => {
  await h.page.locator('#setup').click(); await h.page.locator('#paper').click()
  const letter = h.page.locator('#paper option[value=letter]')
  ok((await letter.boundingBox())!.height < 24, 'drawn by the page')
  const lit = () => h.page.evaluate(() => [...document.querySelectorAll('#paper option')].filter(o => getComputedStyle(o).backgroundColor === 'rgb(0, 0, 128)').map(o => (o as HTMLOptionElement).value))
  eq(await lit(), ['a4']); await letter.hover(); eq(await lit(), ['letter'])
  await h.page.keyboard.press('ArrowDown'); eq(await lit(), ['legal'])
  await letter.click()
  eq(await h.page.locator('#paper').inputValue(), 'letter')
  eq(await h.page.evaluate(() => JSON.parse(localStorage['foolscap.settings']).paper), 'letter')
  const selectable = await h.page.evaluate(() => [...document.querySelectorAll('#app *')].filter(e => !e.closest('.cm-content, input') && [...e.childNodes].some(n => n.nodeType === 3 && n.nodeValue!.trim()) && getComputedStyle(e).userSelect !== 'none').map(e => e.outerHTML.slice(0, 80)))
  eq(selectable, [])
})

test('a style chosen before typing applies to what is typed', '', async h => {
  const k = h.page.keyboard, press = (s: string) => h.page.locator('#' + s).click(), on = () => h.page.evaluate(() => ['bold', 'italic', 'strike'].filter(s => document.getElementById(s)!.getAttribute('aria-pressed') === 'true'))
  await h.put(0); await press('strike'); eq(await h.text(), '', 'nothing inserted yet'); eq(await on(), ['strike'])
  await k.type('gone'); eq(await h.text(), '~~gone~~'); eq(await on(), ['strike'])
  await press('strike'); eq(await on(), [])
  await k.type(' and '); await press('bold'); await k.press('Control+i'); eq(await on(), ['bold', 'italic'])
  await k.type('both'); eq(await h.text(), '~~gone~~ and ***both***')
  await h.put(3); eq(await on(), ['strike'])
  await k.press('Control+a'); await press('bold'); await k.press('Control+z'); eq(await h.text(), '~~gone~~ and ***both***', 'one undo step')
})

test('typing inside emphasis rewraps as if markers were hidden', S.repeat(4), async h => {
  await h.put(await h.at('brown'))
  await h.page.keyboard.type('really very ')
  await h.tick()
  const during = await h.lines()
  await h.put(1)
  eq(await h.lines(), during)
  ok((await h.text()).includes('*really very brown fox'), 'text typed in the right place')
})

test('Return, Backspace and typing', '', async h => {
  const k = h.page.keyboard
  await h.put(0)
  await k.type('One')
  await k.press('Enter'); await k.type('Two')
  eq(await h.text(), 'One\n\nTwo')
  await k.press('Home'); await k.press('Backspace')
  eq(await h.text(), 'OneTwo')
  await k.press('Enter'); eq(await h.text(), 'One\n\nTwo')
  await k.press('End'); await k.press('Shift+Enter'); await k.type('b')
  eq(await h.text(), 'One\n\nTwo\\\nb')
  await k.press('Enter'); await k.type('- a'); await k.press('Enter'); await k.type('b'); await k.press('Enter'); await k.press('Enter'); await k.type('end')
  eq(await h.text(), 'One\n\nTwo\\\nb\n\n- a\n- b\n\nend')
  await k.press('Enter'); await k.type('9. x'); await k.press('Enter'); await k.type('y')
  ok((await h.text()).endsWith('9. x\n10. y'), 'numbering continues')
  for (let i = 0; i < 30; i++) await k.press('Control+z')
  eq(await h.text(), '')
})

test('a file’s trailing newline survives typing at its end', 'Some text\n', async h => {
  await h.put(3)
  await h.page.keyboard.press('Control+End')
  await h.page.keyboard.type('!')
  eq(await h.text(), 'Some text!\n')
})

test('arrow keys visit every line down and up', LONG, async h => {
  await h.put(0)
  const total = (await h.layout()).units.reduce((n, u) => n + (['p', 'h'].includes(u.kind) ? u.n : 0), 0)
  let last = -1, steps = 0
  const seen: number[] = []
  for (; steps < total + 20; steps++) {
    const p = await h.head()
    if (p <= last) throw new Error(`stuck at ${p} after ${steps}`)
    seen.push(p); last = p
    if (p === (await h.text()).length) break
    await h.page.keyboard.press('ArrowDown')
  }
  ok(Math.abs(steps - total) <= 2, `took ${steps} steps for ${total} lines`)
  let up = 0
  const back: number[] = []
  for (; up < total + 20 && (await h.head()) > 0; up++) { back.push(await h.head()); await h.page.keyboard.press('ArrowUp') }
  const doc = await h.text()
  const skipped = seen.filter(p => !back.some(q => Math.abs(p - q) < 4)).map(p => p + ':' + doc.slice(p, p + 12))
  ok(Math.abs(up - total) <= 2, `took ${up} steps up for ${total} lines; skipped ${skipped.slice(0, 8).join(' | ')}`)
})

test('left and right pass a paragraph gap in one step', 'ab\n\ncd', async h => {
  await h.put(2)
  await h.page.keyboard.press('ArrowRight'); eq(await h.head(), 4)
  await h.page.keyboard.press('ArrowLeft'); eq(await h.head(), 2)
})

test('Alt with the up and down arrows moves by paragraphs', '# Head\n\nOne\\\nmore *one*\n\n<div>\nin\nbox</div>\n\n- a\n- b\n\n---\n\n```\nx\n\ny\n```\n\n> q\n>\n> r', async h => {
  const k = h.page.keyboard, text = await h.text(), at = (s: string, end = false) => text.indexOf(s) + (end ? s.length : 0)
  const walk = async (key: string, n: number) => { const out: number[] = []; for (let i = 0; i < n; i++) { await k.press(key); out.push(await h.head()) } return out }
  await h.put(at('One') + 1)
  eq(await walk('Alt+ArrowDown', 7), [at('*one*', true), at('- a', true), at('- b', true), at('x\n\ny', true), at('> q', true), text.length, text.length], 'down')
  eq(await walk('Alt+ArrowUp', 9), [text.length - 1, at('q'), at('x\n'), at('- b') + 2, at('- a') + 2, at('One'), 2, 2, 2], 'up')
  await h.put(at('One') + 1)
  await k.press('Shift+Alt+ArrowDown')
  eq(await h.page.evaluate(() => { const { anchor, head } = foolscap.view.state.selection.main; return [anchor, head] }), [at('One') + 1, at('*one*', true)], 'selecting')
  await h.put(at('in\n')); await h.tick()
  eq(await h.page.locator('.source-box').count(), 1)
  eq(await walk('Alt+ArrowDown', 2), [at('in\n') + 2, at('box</div>', true)], 'in a box')
  await k.press('Alt+ArrowDown'); await h.tick()
  eq(await h.page.locator('.source-box').count(), 0, 'leaves the box')
  eq(await h.text(), text, 'nothing moved')
})

test('Alt with the arrows stops between a paragraph and a quotation right after it', 'Text:\n> quote\nlazy\n\nend', async h => {
  const out: number[] = []
  await h.put(1)
  for (const key of ['Down', 'Down', 'Up', 'Up']) { await h.page.keyboard.press(`Alt+Arrow${key}`); out.push(await h.head()) }
  eq(out, [5, 18, 8, 0])
})

const HTML = 'Before the block.\n\n<div style="padding:20px">\n<b>Hi</b>\n<p>one</p>\n<p>two</p>\n<p>three</p>\n<p>four</p>\n<i>x</i>\n</div>\n\nAfter the block.\n\nAnd more.'
test('an HTML block opens in a box without moving the page', HTML, async h => {
  const k = h.page.keyboard
  const where = () => h.page.evaluate(() => [...document.querySelectorAll('.cm-line')].filter(e => /^(After|And|Before)/.test(e.textContent)).map(e => e.getBoundingClientRect().top))
  await h.put(3)
  const before = await where()
  eq(before.length, 3)
  await k.press('ArrowDown'); await h.tick()
  eq(await h.page.locator('.source-box').count(), 1, 'box opens from above')
  eq(await where(), before, 'text around the box stays')
  await k.type('<!-- -->'); await k.press('Enter'); await k.press('Enter'); await k.type('zz'); await h.tick()
  eq(await where(), before, 'text stays while source grows')
  ok((await h.text()).includes('<!-- -->\n\nzz<div'), 'edits reach the document')
  await k.press('Control+z'); await k.press('Control+z'); await k.press('Control+z'); await h.tick()
  eq(await h.text(), HTML, 'undo works from inside the box')
  eq(await h.page.locator('.source-box .cm-content').innerText().then(t => t.trim().split('\n')[0]), '<div style="padding:20px">')
  for (let i = 0; i < 8; i++) await k.press('ArrowDown')
  await h.tick()
  eq(await h.page.locator('.source-box').count(), 0, 'box closes at the bottom')
  eq(await h.head(), await h.at('After'))
  await k.press('ArrowUp'); await h.tick()
  eq(await h.page.locator('.source-box').count(), 1, 'box opens from below')
  await k.press('Escape'); await h.tick()
  eq(await h.head(), await h.at('After'))
  await h.page.locator('.box').click(); await h.tick()
  eq(await h.page.locator('.source-box').count(), 1, 'box opens on click')
  await h.page.getByText('And more.').click(); await h.tick()
  eq(await h.page.locator('.source-box').count(), 0, 'box closes on click elsewhere')
  ok(await h.head() >= await h.at('And more'), 'click lands where aimed')
  await k.type('Q'); ok(/And.*Q/.test(await h.text()), 'typing continues in the page')
})

for (const [size, viewport] of [['desktop', { width: 1200, height: 900 }], ['narrow', { width: 700, height: 600 }]] as const) {
  test(`clicking a box does not scroll it away (${size})`, null, async h => {
    const state = () => h.page.evaluate(() => { const b = document.querySelector('.source-box')?.getBoundingClientRect(); return { y: foolscap.view.scrollDOM.scrollTop, z: foolscap.view.scaleY, top: b?.top ?? NaN, bottom: b?.bottom ?? NaN, h: innerHeight } })
    for (const [sel, spot] of [['A note in HTML', 'center'], ['A note in HTML', 'low'], ['Common use', 'center']] as const) {
      await h.page.evaluate(([s, low]) => { const v = foolscap.view, a = v.state.doc.toString().indexOf(s); v.dispatch({ effects: (v.constructor as typeof import('@codemirror/view').EditorView).scrollIntoView(a, low ? { y: 'end', yMargin: 90 } : { y: 'center' }) }) }, [sel, spot === 'low'] as const)
      await h.page.waitForTimeout(100)
      // The editor only estimates the height of text it has not drawn, so centre the box itself.
      if (spot === 'center') { await h.page.locator('.box', { hasText: sel }).evaluate(b => b.scrollIntoView({ block: 'center' })); await h.page.waitForTimeout(100) }
      const before = await state(), slot = await h.page.locator('.box', { hasText: sel }).evaluate(b => b.getBoundingClientRect().top)
      await h.page.locator('.box', { hasText: sel }).click(); await h.page.waitForTimeout(150)
      const after = await state()
      ok(after.top >= 0 && after.bottom <= after.h, `${sel} ${spot}: box out of view ${JSON.stringify({ before, after })}`)
      const [l, r] = await h.page.evaluate(() => { const b = document.querySelector('.source-box')!.getBoundingClientRect(), p = foolscap.view.contentDOM.getBoundingClientRect(), z = p.width / foolscap.view.contentDOM.offsetWidth; return [(b.left - p.left) / z, (p.right - b.right) / z].map(Math.round) })
      const edge = sel === 'Common use' ? 94 - 13 : 16 // the table's source fits the text column
      eq([l, r], [edge, edge], 'distance from the sheet’s edges')
      ok(Math.abs(after.top + after.y * after.z - slot - before.y * after.z + 9 * after.z) < 2, `${sel} ${spot}: source is not on the object ${JSON.stringify({ slot, before, after })}`)
      if (spot === 'center') eq(after.y, before.y, `${sel}: page scrolled`)
      await h.page.keyboard.press('Escape'); await h.tick()
    }
  }, { context: { viewport } })
}

for (const font of ['times', 'serif', 'sans', 'courier']) test(`code has nine tenths of the x-height of the text around it (${font})`, 'text `code` more\n\n## Head `code`\n\n```\nblock\n```\n\n<pre><code>html</code></pre>\n\nend', async h => {
  await setUp(h, { font })
  const check = (which: [string, string][]) => h.page.evaluate(which => which.map(([code, text]) => {
    const x = (s: string) => {
      const e = document.querySelector(s)!, c = getComputedStyle(e), t = document.createElement('canvas').getContext('2d')!
      t.font = `${c.fontWeight} ${parseFloat(c.fontSize) * 100}px ${c.fontFamily}`
      return { font: c.fontFamily, x: t.measureText('x').actualBoundingBoxAscent / 100 }
    }
    const a = x(code), b = x(text)
    return { code, font: a.font, off: a.x / b.x / 0.9 - 1, size: getComputedStyle(document.querySelector(code)!).fontSize }
  }), which)
  const p = '.cm-line.u-p'
  const found = await check([['.u-p .t-code', p], ['.u-h2 .t-code', '.cm-line.u-h2'], ['.u-code', p], ['.box-content code', p]])
  await h.put(await h.at('html')); await h.tick()
  found.push(...await check([['.source-box .cm-content', p]]))
  ok(found.every(f => f.font.startsWith('"Courier Prime"') && Math.abs(f.off) < 0.03), JSON.stringify(found))
})

test('a short source lines up with the text, and widens once when a line needs it', 'text\n\n<div>hi</div>\n\nend', async h => {
  const x = () => h.page.evaluate(() => {
    const left = (e: Element) => { const r = document.createRange(); r.selectNodeContents(e); return r.getBoundingClientRect().left }
    return Math.round(left(document.querySelector('.source-box .cm-line')!) - left(document.querySelector('.cm-line.u-p')!))
  })
  await h.put(await h.at('hi')); await h.tick()
  eq(await x(), 0, 'aligned')
  await h.page.keyboard.type('a'.repeat(40)); await h.tick(); eq(await x(), 0, 'still aligned')
  await h.page.keyboard.type('b'.repeat(17)); await h.tick(); eq(await x(), 16 + 13 - 94, 'wide')
  eq(await h.page.evaluate(() => document.querySelector('.source-box .cm-line')!.getBoundingClientRect().height), 20, 'on one line')
  for (let i = 0; i < 30; i++) await h.page.keyboard.press('Backspace')
  await h.tick(); eq(await x(), 16 + 13 - 94, 'stays wide while open')
  await h.page.keyboard.press('Escape'); await h.put(await h.at('<div>') + 6); await h.tick()
  eq(await x(), 0, 'aligned when reopened')
})

test('editing a page break or comment does not move the pages', 'one\n\n\\newpage\n\ntwo\n\n<!-- note -->\n\nthree', async h => {
  const { breakPos } = await h.layout()
  eq(breakPos.length, 1)
  for (const s of ['newpage', 'note']) {
    await h.put(await h.at(s)); await h.tick()
    eq(await h.page.locator('.source-box').count(), 1)
    eq((await h.layout()).breakPos, breakPos)
    await h.page.keyboard.press('Escape'); await h.tick()
  }
})

test('typing a table opens the box and keeps the keystrokes', 'x', async h => {
  const k = h.page.keyboard
  await h.put(1); await k.press('Enter')
  await k.type('| a | b |'); await k.press('Enter'); await k.type('|---|---|', { delay: 15 }); await k.press('Enter'); await k.type('| 1 | 2 |', { delay: 15 })
  eq(await h.text(), 'x\n\n| a | b |\n|---|---|\n| 1 | 2 |')
  await k.press('ArrowDown'); await h.tick(); await k.type('after')
  eq(await h.text(), 'x\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\nafter')
  eq(await h.page.locator('.md-table td').allInnerTexts(), ['1', '2'])
})

test('typing HTML opens the box mid-word', 'x', async h => {
  await h.put(1); await h.page.keyboard.press('Enter')
  await h.page.keyboard.type('<div>hello</div>', { delay: 15 })
  eq(await h.text(), 'x\n\n<div>hello</div>')
})

test('scripts and handlers in HTML do not run', '<div><img src="x" onerror="window.bad=1"><script>window.bad=2</script><a href="javascript:window.bad=3">a</a></div>\n\nx', async h => {
  await h.page.waitForTimeout(200)
  eq(await h.page.evaluate(() => (window as { bad?: number }).bad ?? null), null)
  eq(await h.page.locator('.box a[href]').count(), 0)
})

test('clicking emphasis places the cursor without selecting', S.repeat(3), async h => {
  const b = (await h.page.locator('.t-em').first().boundingBox())!
  await h.page.mouse.move(b.x + 60, b.y + b.height / 2); await h.page.mouse.down()
  await h.page.mouse.move(b.x + 61, b.y + b.height / 2); await h.page.mouse.up(); await h.tick()
  eq(await h.page.evaluate(() => foolscap.view.state.selection.main.empty), true)
  ok(await h.page.locator('.control').count() >= 2, 'markers show after release')
})

test('tasks toggle on click', '- [ ] one\n- [x] two', async h => {
  await h.page.locator('.task').first().click()
  eq(await h.text(), '- [x] one\n- [x] two')
})

test('odd inputs keep their text visible', '[sic] and 2 * 3 * 4, snake_case_word\n\n---\n\n\\*not em\\*\n\n<!-- pagebreak -->\n\nnext\n\n> - quoted item\n> - two\n\n1. a\n   - b\n\n     para\n2. c', async h => {
  const t = await h.lines()
  for (const s of ['[sic] and 2 * 3 * 4, snake_case_word', '*not em*', 'next', 'quoted item', 'para']) ok(t.includes(s), 'missing: ' + s + '\n' + t)
  eq((await h.layout()).breakPos.length, 1)
}, { context: { viewport: { width: 1200, height: 2400 } } })

test('the sheet keeps its width in a window narrower than the page (default settings)', '---\ntitle: T\n---\n\n' + LONG.replaceAll('## ', '---\n\n## '), async h => {
  await h.page.locator('#zoom-in').click()
  const seen = await h.page.evaluate(async () => {
    const v = foolscap.view, page = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--page-w')), out = new Set<string>()
    if (v.scrollDOM.clientWidth >= page) return ['the window is not narrower than the page']
    for (let y = 0; y < 4000; y += 300) {
      v.scrollDOM.scrollTop = y
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
      out.add(`${v.contentDOM.offsetWidth - page}`)
    }
    return [...out]
  })
  eq(seen, ['0'], 'width of the sheet, beyond that of the page')
}, { context: { viewport: { width: 760, height: 700 } } })

test('rules are centred and half as wide as the text (default settings)', 'One\n\n---\n\n<div>two<hr>three<hr width="100%"></div>\n\nend', async h => {
  await h.put(await h.at('end'))
  const got = await h.page.evaluate(() => {
    const line = document.querySelector<HTMLElement>('.cm-line.rule')!, after = getComputedStyle(line, '::after')
    const box = document.querySelector('.box-content')!.getBoundingClientRect()
    const part = (left: number, width: number, all: number) => [left / all, width / all].map(v => Math.round(v * 100))
    return [part(parseFloat(after.left), parseFloat(after.width), line.clientWidth),
      ...[...document.querySelectorAll('.box-content hr')].map(e => { const r = e.getBoundingClientRect(); return part(r.left - box.left, r.width, box.width) })]
  })
  eq(got, [[25, 50], [25, 50], [0, 100]], 'left edge and width in per cent of the text')
})

test('printed pages match the screen', LONG + '\n\n' + HTML, async h => {
  const n = (await h.layout()).breakPos.length + 1
  await h.page.evaluate(() => dispatchEvent(new Event('beforeprint')))
  await h.page.emulateMedia({ media: 'print' })
  const over = await h.page.evaluate(() => [...document.querySelectorAll('.sheet')].map(s => s.querySelector('.typo')!.getBoundingClientRect().height))
  eq(over.length, n)
  ok(Math.max(...over) <= 1122 - 2 * 94 + 13, 'sheet overflows: ' + Math.max(...over))
  const pdf = await h.page.pdf({ preferCSSPageSize: true, printBackground: true })
  eq((pdf.toString('latin1').match(/\/Type\s*\/Page\b(?!s)/g) ?? []).length, n, 'pdf pages')
})

test('publishing markup for pictures shows as pictures', `---\ntitle: "A post"\nstatus: draft\n---\nFirst paragraph.\n\n\n\n<figure>${responsive(0)}<figcaption>(16 Aug 2026)</figcaption></figure>\n\n\n${responsive(1, 'Tall', 1067)}\n(17 Aug **2026**)\n\n${responsive(2)}\n\n## Door\n\nText with <img src="x.png" width="10" height="10"> inside.`, async h => {
  eq((await h.layout()).units.filter(u => u.kind !== 'sep').map(u => u.kind), ['box', 'p', 'empty', 'box', 'empty', 'box', 'box', 'h', 'p'])
  const [front, figure, tall, wide] = (await h.layout()).units.filter(u => u.kind === 'box')
  ok(front.h > 80, 'title and table')
  // 604 px wide pictures at 4:3, and one that is as tall as the page allows, with its caption cut off by the page.
  eq(wide.h, 454, 'height is known before the picture loads')
  ok(figure.h > 454, 'room for the caption')
  ok(tall.h > 800, 'tall picture')
  await h.put(tall.from + 5)
  ok((await h.page.locator('.source-box .cm-content').innerText()).startsWith('<a href='), 'source opens')
  await h.page.keyboard.press('Escape')
  ok((await h.page.locator('.box', { hasText: '17 Aug' }).innerHTML()).includes('<strong>2026</strong>'), 'markdown around the tags counts')
})

const SNIPPETS = ['a', ' ', '\n', '\n\n', '*', '**', '`', '# ', '- ', '> ', '1. ', '    ', '```\n', '---\n', '---\ntitle: x\n---\n', '<div>', '</div>\n', '<!-- pagebreak -->\n\n', '| a | b |\n|---|---|\n| c | d |\n', '![x](missing.png)', 'word '.repeat(60), '\n\nNew paragraph.\n\n', '\\', '[', '](x)', '<img src="a.png" width="80" height="40">', '[^1]', '[^2]', '\n\n[^1]: A note with some words.\n\n', '\n\n[^2]: ', '[^b]: x\n']
const ONE = documents['one paragraph']()
const NOTED = LONG.replace('lazy dog', 'lazy dog[^dog]').replace('P3 The', 'P3 The[^c]').replace(/(P20 .*?naturally\.)/, '$1[^late]')
  .replace('\n\nP2 ', '\n\n[^dog]: The *dog* is “lazy”.\n\nP2 ') + '\n\n[^late]: ' + S.repeat(3) + '\n\n[^c]: Second.\n\n[^none]: Nobody asks.'
for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) {
  test(`after random edits the layout equals a new one (${seed})`, seed > 6 ? NOTED + '\n\nMore.[^1] And.[^2]\n\n[^1]: ' + 'long note '.repeat(700) : seed > 4 ? ONE.slice(0, 15_000) : seed % 2 ? LONG.slice(0, 9000) + '\n\n' + HTML : documents.formatted().slice(0, 12_000), async h => {
    const bad = await h.page.evaluate(async ([seed, all]) => {
      let snippets = all
      const { view } = foolscap
      let r = seed * 7919
      const random = (n: number) => { r = (r * 1664525 + 1013904223) >>> 0; return Math.floor((r / 2 ** 32) * n) }
      if ((seed > 2 && seed < 6) || seed === 8) for (const [id, v] of [['paragraphs', 'indent'], ['justify', 'true']]) {
        const e = document.getElementById(id) as HTMLInputElement
        if (e.type === 'checkbox') e.checked = true; else e.value = v
        e.dispatchEvent(new Event('input', { bubbles: true }))
      }
      if (seed === 2 || seed === 3) view.focus()
      if (seed === 5 || seed === 6) snippets = snippets.filter(s => !s.includes('\n')) // boxes open when the cursor lands in one
      const log: string[] = []
      let compared = 0
      for (let i = 0; i < 250; i++) {
        const n = view.state.doc.length, from = random(n + 1), kind = random(10)
        if (kind === 0) view.dispatch({ selection: { anchor: from }, scrollIntoView: true })
        else {
          const to = Math.min(n, from + (kind < 5 ? 0 : random(kind === 9 ? 400 : 6)))
          const insert = kind === 8 ? '' : snippets[random(snippets.length)]
          view.dispatch({ changes: { from, to, insert }, selection: { anchor: from + insert.length } })
          log.push(`${from}-${to} ${JSON.stringify(insert.slice(0, 20))}`)
        }
        await Promise.resolve(); await Promise.resolve()
        if (i % 5) continue
        // An open box keeps its old height, so it has to close before comparing.
        document.querySelector('.source-box .cm-content')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', keyCode: 27, bubbles: true, cancelable: true }))
        view.contentDOM.blur()
        await new Promise(r => setTimeout(r))
        foolscap.settle()
        compared++
        const a = view.state.field(foolscap.layoutField), b = foolscap.fresh()
        const shape = (l: typeof a) => ({
          units: l.units.map((u, i) => `${l.starts[i]}+${u.len} ${u.kind} ${u.n} ${u.h} ${u.cls} ${u.first} ${u.box?.type} ${u.text === '' || u.text === view.state.sliceDoc(l.starts[i], l.starts[i] + u.len)}`),
          breaks: l.breaks, notes: [l.noteKey, l.endFoot, l.notes.map(n => [n.i, n.ref, n.box.lines, n.box.html])], typeset: l.units.map(u => u.info?.breaks && u.n > 1 ? [u.info.breaks, u.justify && u.info.spacing] : 0), breakPos: l.breakPos, endY: l.endY, words: l.words, starts: l.starts.length,
          deco: [l.lines, l.gaps].map(set => { const out: string[] = []; set.between(0, view.state.doc.length, (f, t, d) => { out.push(`${f}-${t} ${d.spec.class ?? ''} ${d.spec.widget?.height ?? d.spec.widget?.h ?? ''}`) }); return out }),
        })
        const x = shape(a), y = shape(b)
        x.typeset.forEach((t, i) => { if (!t || !y.typeset[i]) x.typeset[i] = y.typeset[i] = 0 })
        for (const k of ['starts', 'units', 'notes', 'breaks', 'typeset', 'breakPos', 'endY', 'words', 'deco'] as const) {
          if (JSON.stringify(x[k]) === JSON.stringify(y[k])) continue
          const p = [x[k], y[k]].map(v => Array.isArray(v) ? v.flat() : [v]), at = p[0].findIndex((v, i) => JSON.stringify(v) !== JSON.stringify(p[1][i]))
          return `edit ${i}, ${k}[${at}]: ${JSON.stringify(p[0].slice(at, at + 3))} instead of ${JSON.stringify(p[1].slice(at, at + 3))} after ${log.slice(-5).join(', ')}`
        }
      }
      return compared > 15 ? '' : `only ${compared} comparisons`
    }, [seed, SNIPPETS] as const)
    eq(bad, '')
  })
}

for (const mode of ['plain', 'default']) test(`footnotes stand at the foot of their page (${mode})`, NOTED, async h => {
  await h.page.evaluate(() => foolscap.settle())
  const r = await h.page.evaluate(() => {
    const l = foolscap.view.state.field(foolscap.layoutField)
    return { feet: [...l.breaks.map(b => b.foot), l.endFoot].map(f => f?.map(p => p.id)), at: l.notes.map(n => l.starts[n.ref]), pages: l.breakPos }
  })
  eq(r.at.length, 3)
  r.at.slice(0, 2).forEach((_, i) => ok(r.feet[0]?.includes(i + 1), `note ${i + 1} on the first page`))
  eq(r.feet.flat().filter(Boolean), [1, 2, 3])
  const box = await h.page.evaluate(() => {
    const v = foolscap.view, r = (e: Element) => e.getBoundingClientRect()
    const notes = v.contentDOM.querySelector('.gap .notes')!, gap = r(notes.parentElement!)
    const lines = [...v.contentDOM.querySelectorAll('.cm-line.u')].map(r).filter(b => b.bottom <= gap.top + 1 && b.height)
    return { text: notes.textContent, numbers: [...v.contentDOM.querySelectorAll('.cm-line .t-note')].slice(0, 2).map(e => e.textContent), top: r(notes).top, bottom: r(notes).bottom, page: r(v.contentDOM).top, last: Math.max(...lines.map(b => b.bottom)), left: r(notes).left - r(v.contentDOM).left }
  })
  eq(box.numbers, ['1', '2'])
  ok(box.text!.replace(/\u00ad/g, '') === '1The dog is “lazy”.2Second.', box.text!)
  ok(box.last <= box.top + 1, 'text ends above the notes')
  ok(Math.abs(box.left - 94) < 2, `aligned with the text (${box.left})`)
  // 297 mm less the bottom margin of 25 mm; the page may start with a margin of its own.
  ok(Math.abs((await h.page.evaluate(() => { const n = document.querySelector('.gap .notes')!.getBoundingClientRect().bottom, d = document.querySelector('.gap-desk')!.getBoundingClientRect().top; return d - n })) - 94) < 2, 'on the bottom margin')
  ok(await h.page.locator('.box-note').count() <= 1, 'unused notes stay in the text')
  // Printing.
  await h.page.evaluate(() => dispatchEvent(new Event('beforeprint')))
  eq(await h.page.evaluate(() => [...document.querySelectorAll('.sheet')].flatMap((s, i) => [...s.querySelectorAll('.note[data-note]')].map(n => `${i}:${n.getAttribute('data-note')}`)).length), 3)
})

test('footnotes open at the foot of the page and lead back to the text', NOTED, async h => {
  const before = await h.text()
  await h.page.locator('.note[data-note="1"]').first().scrollIntoViewIfNeeded()
  await h.page.locator('.note[data-note="1"]').first().click()
  await h.page.locator('.source-box').waitFor()
  const a = await h.page.locator('.source-box').boundingBox(), b = await h.page.locator('.note[data-note="1"]').first().boundingBox()
  ok(a!.y <= b!.y && a!.y + a!.height >= b!.y + b!.height, 'the box covers the note')
  await h.page.keyboard.type(' "Yes" -- so')
  await h.page.keyboard.press('ArrowLeft')
  await h.page.keyboard.press('Escape')
  await h.tick()
  eq(await h.text(), before.replace('“lazy”.', '“lazy”. “Yes” – so'))
  eq(await h.head(), before.indexOf('[^dog]') + 6)
  eq(await h.page.locator('.source-box').count(), 0)
  ok((await h.page.locator('.note[data-note="1"]').first().textContent())!.includes('Yes'), 'shows the change')
  // The third one is on a page that is not drawn yet.
  await h.page.evaluate(() => document.querySelector<HTMLElement>('.cm-scroller')!.scrollTop = 0)
  await h.put((await h.at('[^late]')) + 3)
  await h.page.locator('.t-note').filter({ hasText: 'late' }).click({ modifiers: ['ControlOrMeta'] })
  await h.page.locator('.source-box').waitFor()
  ok((await h.page.locator('.source-box .cm-content').innerText()).startsWith('[^late]:'), 'opens the right one')
})

test('the cursor passes over the place where a footnote is written', 'One.[^1]\n\n[^1]: Note.\n\nTwo.\n\n[^2]: Loose.\n\nThree.[^3]\n\n[^3]: Last.\n', async h => {
  await h.put((await h.at('One.[^1]')) + 8)
  await h.page.keyboard.press('ArrowRight'); await h.tick()
  eq(await h.head(), await h.at('Two.'))
  await h.page.keyboard.press('ArrowLeft'); await h.tick()
  eq(await h.head(), 8)
  await h.page.keyboard.press('ArrowDown'); await h.tick()
  ok((await h.head()) >= await h.at('Two.') && (await h.head()) <= (await h.at('Two.')) + 4, 'down')
  await h.page.keyboard.press('ControlOrMeta+End'); await h.tick()
  eq(await h.head(), (await h.at('Three.')) + 10)
  eq(await h.page.locator('.source-box').count(), 0)
  await h.page.keyboard.type(' x')
  ok((await h.text()).includes('Three.[^3] x\n\n[^3]'), 'writes after the text')
  eq((await h.layout()).units.filter(u => u.kind === 'box').map(u => u.h > 0), [false, true, false])
})

test('the footnote button', 'First one here.\n\nSecond.', async h => {
  await h.put(9)
  await h.page.click('#footnote')
  await h.page.locator('.source-box').waitFor()
  await h.page.keyboard.type('About it.')
  await h.page.keyboard.press('Escape'); await h.tick()
  eq(await h.text(), 'First one[^1] here.\n\n[^1]: About it.\n\nSecond.')
  eq(await h.head(), 13)
  // An earlier one becomes number one, and its text goes after the other.
  await h.put(5)
  await h.page.keyboard.press('ControlOrMeta+Alt+f')
  await h.page.locator('.source-box').waitFor()
  await h.page.keyboard.type('Earlier.')
  await h.page.keyboard.press('Escape'); await h.tick()
  eq(await h.text(), 'First[^2] one[^1] here.\n\n[^1]: About it.\n\n[^2]: Earlier.\n\nSecond.')
  eq(await h.page.locator('.notes').innerText().then(s => s.replace(/\s+/g, ' ').trim()), '1Earlier. 2About it.')
  await h.put((await h.text()).length)
  await h.page.click('#footnote')
  await h.page.locator('.source-box').waitFor()
  ok((await h.text()).endsWith('Second.[^3]\n\n[^3]: '), 'at the end')
  // On a reference, the button opens what is there.
  await h.page.keyboard.press('Escape'); await h.tick()
  await h.put(7)
  await h.page.click('#footnote')
  await h.page.locator('.source-box').waitFor()
  ok((await h.page.locator('.source-box .cm-content').innerText()).startsWith('[^2]:'), 'opens')
})

test('the cursor cannot leave front matter upwards', '---\ntitle: x\nstatus: draft\n---\nText.', async h => {
  const before = await h.text()
  await h.put(await h.at('Text'))
  await h.page.keyboard.press('ArrowUp')
  await h.page.locator('.source-box').waitFor()
  for (const key of ['ArrowUp', 'ArrowUp', 'ArrowUp', 'ArrowUp', 'ArrowUp', 'ArrowUp', 'ArrowLeft', 'ArrowLeft']) await h.page.keyboard.press(key)
  await h.tick()
  eq(await h.text(), before)
  eq(await h.head(), 0)
  eq((await h.layout()).units.map(u => u.kind), ['box', 'p'])
  // Downwards it still leads into the text.
  for (let i = 0; i < 4; i++) await h.page.keyboard.press('ArrowDown')
  await h.tick()
  eq(await h.page.locator('.source-box').count(), 0)
  eq(await h.head(), before.indexOf('Text'))
  eq(await h.text(), before)
})

test('front matter shows as a title and a table', '---\ntitle: "Catio 3: Let’s <i>go</i>"\nstatus: draft\ndate: 2026-11-05T12:06:36+0000\nversion: 1.10\ntags: [cats, wood]\nempty:\nauthor:\n  name: Someone\n---\nText.', async h => {
  const front = h.page.locator('.box .front')
  eq(await front.locator('.front-title').innerText(), 'Catio 3: Let’s <i>go</i>')
  eq(await front.evaluate(e => [...e.querySelectorAll(':scope > table > tbody > tr')].map(r => [...r.children].map(c => c.textContent))),
    [['status', 'draft'], ['date', '2026-11-05T12:06:36+0000'], ['version', '1.10'], ['tags', 'cats, wood'], ['empty', ''], ['author', 'nameSomeone']])
  const [title, page] = await h.page.evaluate(() => ['.front-title', '.cm-content'].map(s => { const e = document.querySelector(s)!, r = document.createRange(); r.selectNodeContents(e); const b = (s === '.cm-content' ? e : r).getBoundingClientRect(); return b.left + b.width / 2 }))
  ok(Math.abs(title - page) < 1, 'title is centred')
  // Focus alone leaves it closed, because the cursor starts in the text.
  await h.page.evaluate(() => foolscap.view.focus()); await h.tick()
  eq(await h.page.locator('.source-box').count(), 0)
  await front.click(); await h.page.locator('.source-box').waitFor()
  await h.page.keyboard.press('Escape'); await h.tick()
  // Broken YAML shows as it is.
  const at = await h.at('draft') + 5
  await h.page.evaluate(at => foolscap.view.dispatch({ changes: { from: at, insert: ': x: "' } }), at); await h.tick()
  ok((await front.innerText()).includes('status: draft: x: "'), 'source as text')
})

test('front matter shows its changes when its box closes', '---\ntitle: Old\nstatus: draft\n---\n\nText.\n\nMore.', async h => {
  const front = h.page.locator('.box .front'), box = h.page.locator('.source-box')
  const edit = async (line: number, text: string) => {
    await front.click(); await box.waitFor()
    await box.locator('.cm-line').nth(line).click()
    await h.page.keyboard.press('End'); await h.page.keyboard.type(text)
  }
  await edit(1, 'er'); await h.page.keyboard.press('Escape'); await h.tick()
  eq(await box.count(), 0)
  eq(await front.locator('.front-title').innerText(), 'Older')
  // A new row makes it taller, which moves the text.
  const { h: before } = (await h.layout()).units[0]
  await edit(2, 'ed\ntags: cats'); await h.page.locator('.cm-line', { hasText: 'More' }).click(); await h.tick()
  eq(await box.count(), 0)
  eq(await front.locator('td').allInnerTexts(), ['drafted', 'cats'])
  ok((await h.layout()).units[0].h > before, 'taller')
  // Closing it without a change leaves it as it is.
  await front.click(); await box.waitFor(); await h.page.keyboard.press('Escape'); await h.tick()
  eq(await front.locator('.front-title').innerText(), 'Older')
})

test('justified, indented text is the default', LONG, async h => {
  const u = await h.page.evaluate(() => foolscap.view.state.field(foolscap.layoutField).units.filter(u => u.kind === 'p').slice(0, 3).map(u => [u.justify, u.first]))
  eq(u, [[true, 0], [true, 24], [true, 24]])
})

test('new defaults reach people with stored settings (default)', LONG, async h => {
  const font = () => h.page.evaluate(() => getComputedStyle(foolscap.view.contentDOM).fontFamily)
  ok(/^"?Times New Roman/.test(await font()), 'Times is the default')
  const stored = () => h.page.evaluate(() => JSON.parse(localStorage['foolscap.settings']))
  await setUp(h, { size: 11 }); eq(await stored(), { size: 11 }, 'only what was chosen is stored')
  // What an earlier version stored after changing just the size.
  await h.page.evaluate(() => { localStorage['foolscap.settings'] = JSON.stringify({ paper: 'a4', customW: 210, customH: 297, marginX: 25, marginY: 25, font: 'serif', size: 11, leading: 1.5, gap: 0.5, paragraphs: 'gap', indent: 1.5, justify: false, zoom: 'fit' }) })
  await h.page.reload(); await h.page.waitForFunction(() => window.foolscap)
  ok(/^"?Times New Roman/.test(await font()), 'the old default font is dropped')
  await setUp(h, { font: 'courier' }); eq(await stored(), { font: 'courier', size: 11 })
})

test('the draft survives a reload', 'start', async h => {
  await h.put(5); await h.page.keyboard.type(' more')
  await h.page.reload(); await h.page.waitForFunction(() => window.foolscap)
  eq(await h.text(), 'start more')
})

test('typing stays fast in a long document', Array.from({ length: 1500 }, (_, i) => `P${i} ` + S.repeat(2)).join('\n\n'), async h => {
  await h.put(await h.at('P700 ') + 5)
  const ms = await h.page.evaluate(() => {
    const v = foolscap.view, t = performance.now()
    for (let i = 0; i < 30; i++) v.dispatch({ changes: { from: v.state.selection.main.head, insert: 'a' }, selection: { anchor: v.state.selection.main.head + 1 } })
    return (performance.now() - t) / 30
  })
  console.log(`     ${ms.toFixed(1)} ms per keystroke, ${await h.count()}`)
  ok(ms < 50, 'too slow')
}, { alone: true })

test('smart quotes, dashes and ellipses while typing', '', async h => {
  const { keyboard } = h.page
  await h.put(0)
  await keyboard.type(`"It's 'so'," 1--2 and---then`)
  eq(await h.text(), '“It’s ‘so’,” 1–2 and—then')
  // Undo gives back what was typed.
  await keyboard.type('"')
  await keyboard.press('ControlOrMeta+z')
  eq((await h.text()).slice(-5), 'then"')
  await keyboard.press('Backspace')
  await keyboard.press('Enter')
  await keyboard.type('---')
  eq((await h.text()).slice(-3), '---', 'a rule')
  await keyboard.press('Enter')
  await keyboard.type('-- so `a "b" -- c` **"d"**')
  ok((await h.text()).endsWith('– so `a "b" -- c` **“d”**'), await h.text())
  await keyboard.press('Enter')
  await h.page.locator('#bold').click()
  await keyboard.type('"e"')
  ok((await h.text()).endsWith('**“e”**'), await h.text())
  await h.put((await h.text()).length)
  await keyboard.press('Enter')
  await keyboard.type('"Well..." a.. `b...` \\... c....')
  ok((await h.text()).endsWith('“Well…” a.. `b...` \\... c….'), await h.text())
  await keyboard.type(' www.a.b/c... d...')
  ok((await h.text()).endsWith(' www.a.b/c... d…'), await h.text())
  await keyboard.press('ControlOrMeta+z')
  ok((await h.text()).endsWith(' d...'), 'undo gives back the dots')
  await h.page.locator('#setup').click()
  await h.page.locator('#smart').uncheck()
  await h.put((await h.text()).length)
  await keyboard.type(' "f" -- g...')
  ok((await h.text()).endsWith('d... "f" -- g...'), await h.text())
})
test('converts the whole document between smart and plain', `---\ntitle: "a -- b"\n---\n\n"One" -- two\n\n\`"code"\`\n\n<p title="x">"three"</p>`, async h => {
  const before = await h.text()
  await h.page.locator('#setup').click()
  await h.page.locator('#smarten').click()
  const smart = `---\ntitle: "a -- b"\n---\n\n“One” – two\n\n\`"code"\`\n\n<p title="x">“three”</p>`
  eq(await h.text(), smart)
  ok((await h.page.locator('#converted').innerText()).startsWith('5 places changed'), 'says how many')
  await h.page.locator('#plainen').click()
  eq(await h.text(), before)
  await h.page.locator('.cm-content').press('ControlOrMeta+z')
  eq(await h.text(), smart, 'one undo step')
})
test('counts one word as one', 'Hello', async h => { ok((await h.count()).includes('1 word') && !(await h.count()).includes('words'), await h.count()) })

const shared = queue.filter(t => !t.alone)
await Promise.all(Array.from({ length: Math.min(4, availableParallelism()) }, async () => { while (shared.length) await shared.shift()!.run() }))
for (const t of queue) if (t.alone) await t.run() // timing is only meaningful without neighbours

await browser.close()
await server.close()
console.log(failed ? `${failed} failed` : 'all passed')
process.exit(failed ? 1 : 0)
