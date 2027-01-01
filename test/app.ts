// Drives the built desktop app. Usage: pnpm e2e:app [part of a test’s name]  (on Linux without a display: xvfb-run -a pnpm e2e:app)
import fs from 'fs'
import os from 'os'
import path from 'path'
import { pathToFileURL } from 'url'
import type { Dialog, MenuItem } from 'electron'
import { _electron, type ElectronApplication, type Page } from 'playwright'

// Outside Electron, the package exports the path of its executable.
const executablePath = (await import('electron')).default as unknown as string
const eq = (a: unknown, b: unknown, what = '') => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${what} got ${JSON.stringify(a)} want ${JSON.stringify(b)}`) }
const ok = (v: unknown, what: string) => { if (!v) throw new Error(what) }
const until = async (f: () => boolean | Promise<boolean>, what: string) => { for (let i = 0; i < 80; i++) { if (await f()) return; await new Promise(r => setTimeout(r, 50)) } throw new Error('timed out: ' + what) }

// Node exits quietly when a test waits for something that can no longer happen, so report those.
const unfinished = new Set<string>()
process.on('exit', () => {
  for (const name of unfinished) { console.log(`FAIL ${name}\n     did not finish`); process.exitCode = 1 }
})

interface Tools { dir: string; file: string; launch(...args: string[]): Promise<{ app: ElectronApplication; page: Page; menu(label: string): Promise<void> }> }
async function test(name: string, fn: (t: Tools) => Promise<void>) {
  if (process.argv[2] && !name.includes(process.argv[2])) return
  unfinished.add(name)
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'foolscap-'))
  const file = path.join(dir, 'note.md')
  const apps: ElectronApplication[] = []
  const launch: Tools['launch'] = async (...args) => {
    const app = await _electron.launch({ executablePath, args: ['.', '--no-sandbox', ...args], env: { ...process.env as Record<string, string>, FOOLSCAP_PROFILE: path.join(dir, 'profile') } })
    apps.push(app)
    // The outline can come back before the documents do.
    const document = () => app.windows().find(p => p.url().endsWith('index.html'))
    await app.firstWindow()
    await until(() => !!document(), 'a document')
    const page = document()!
    await page.waitForFunction(() => window.foolscap)
    return { app, page, menu: label => app.evaluate(({ Menu, BrowserWindow }, l) => {
      const find = (items: MenuItem[]): MenuItem | undefined => { for (const i of items) { if (i.label === l) return i; const s = i.submenu && find(i.submenu.items); if (s) return s } }
      find(Menu.getApplicationMenu()!.items)!.click(undefined, BrowserWindow.getAllWindows()[0])
    }, label) }
  }
  try { await fn({ dir, file, launch }); console.log('ok   ' + name) }
  catch (e) { process.exitCode = 1; console.log(`FAIL ${name}\n     ${(e as Error).message.slice(0, 800)}`) }
  unfinished.delete(name)
  for (const a of apps) try { a.process().kill('SIGKILL') } catch { /* gone */ }
  // Helper processes outlive the killed app for a moment and still write to the profile.
  await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }).catch(e => console.log(`     left ${dir} behind: ${e.message}`))
}
const text = (p: Page) => p.evaluate(() => foolscap.view.state.doc.toString())
const toEnd = (p: Page) => p.evaluate(() => { const v = foolscap.view; v.focus(); v.dispatch({ selection: { anchor: v.state.doc.length } }) })
const answer = (app: ElectronApplication, method: keyof Dialog, value: unknown) =>
  app.evaluate(({ dialog }, { method, value }) => { Object.assign(dialog, { [method]: async () => value }) }, { method, value })

await Promise.all([
  test('opens a file, autosaves, keeps Windows line endings, picks up outside edits', async ({ file, launch }) => {
    fs.writeFileSync(file, '# Hi\r\n\r\ntext')
    const { app, page } = await launch(file)
    eq(await text(page), '# Hi\n\ntext')
    eq(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getTitle()), 'note.md')
    await toEnd(page); await page.keyboard.type(' more')
    await until(() => fs.readFileSync(file, 'utf8') === '# Hi\r\n\r\ntext more', 'autosave')
    await until(async () => await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getTitle()) === 'note.md', 'no longer marked as edited')
    fs.writeFileSync(file, 'from elsewhere')
    await page.evaluate(() => dispatchEvent(new Event('focus')))
    await until(async () => await text(page) === 'from elsewhere', 'reload')
    // Changed on both sides: ask, and overwrite nothing.
    await toEnd(page); await page.keyboard.type('!')
    fs.writeFileSync(file, 'other')
    await page.locator('#notice button').first().waitFor()
    eq(fs.readFileSync(file, 'utf8'), 'other')
    await page.getByText('Keep this version').click()
    await until(() => fs.readFileSync(file, 'utf8') === 'from elsewhere!', 'keep mine')
  }),
  test('the spell-checker sees hyphenated words whole', async ({ dir, file, launch }) => {
    // A stand-in for the dictionary, which would have to be downloaded: it knows every word but one.
    const preload = path.join(dir, 'spelling.cjs')
    fs.writeFileSync(preload, `const { webFrame, contextBridge } = require('electron'), seen = []
      contextBridge.exposeInMainWorld('checked', () => seen)
      webFrame.setSpellCheckProvider('en-GB', { spellCheck(words, done) { seen.push(...words); done(words.filter(w => w === 'inconveniencingly')) } })`)
    fs.writeFileSync(file, '')
    const { app, page } = await launch(file)
    await app.evaluate(({ BrowserWindow, Menu }, filePath) => {
      const page = BrowserWindow.getAllWindows()[0].webContents
      page.session.registerPreloadScript({ type: 'frame', filePath })
      Menu.prototype.popup = () => {}
      page.on('context-menu', (_e, p) => { if (p.misspelledWord) page.replaceMisspelling('annoying') })
    }, preload)
    await page.reload(); await page.waitForFunction(() => window.foolscap)
    // Lines of few, long words that cannot be split, moved along until the one that can be is hyphenated.
    const found = await page.evaluate(() => {
      const v = foolscap.view, word = 'inconveniencingly'
      for (let n = 1; n < 60; n++) {
        const text = 'I'.repeat(n) + ' strengths'.repeat(6) + ' ' + word + ' strengths'.repeat(3)
        v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: text } })
        foolscap.settle()
        const start = text.indexOf(word), breaks = v.state.field(foolscap.layoutField).units[0].info!.hyphens ?? []
        if (breaks.some(b => b > start && b < start + word.length)) {
          v.focus(); v.dispatch({ changes: { from: 0, to: v.state.doc.length } })
          return { start, text }
        }
      }
    })
    ok(found, 'hyphenated')
    const { start, text: words } = found!
    await page.keyboard.type(words + ' ')
    const checked = () => page.evaluate(() => (window as unknown as { checked(): string[] }).checked())
    await until(async () => (await checked()).includes('inconveniencingly'), 'the whole word')
    const before = await text(page)
    // Right-click its second half.
    const at = await page.evaluate(s => { const c = foolscap.view.coordsAtPos(s + 'inconveniencing'.length)!; return { x: c.left, y: (c.top + c.bottom) / 2 } }, start)
    await until(async () => { await page.mouse.click(at.x, at.y, { button: 'right' }); return await text(page) !== before }, 'replaced')
    eq(await text(page), before.replace('inconveniencingly', 'annoying'))
  }),
  test('closing right after typing still saves', async ({ file, launch }) => {
    fs.writeFileSync(file, 'a')
    const { app, page } = await launch(file)
    await toEnd(page); await page.keyboard.type('bc')
    const gone = app.waitForEvent('close')
    await app.evaluate(({ app }) => app.quit()).catch(() => {})
    await gone
    eq(fs.readFileSync(file, 'utf8'), 'abc')
  }),
  test('an untitled text asks before closing, and can be saved', async ({ file, launch }) => {
    const { app, page } = await launch()
    await toEnd(page); await page.keyboard.type(' xyz')
    await answer(app, 'showMessageBox', { response: 1 })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close())
    await new Promise(r => setTimeout(r, 400))
    eq(app.windows().length, 1, 'cancel keeps the window')
    await answer(app, 'showMessageBox', { response: 0 })
    await answer(app, 'showSaveDialog', { canceled: false, filePath: file })
    const gone = app.waitForEvent('close')
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close()).catch(() => {})
    await gone
    eq(fs.readFileSync(file, 'utf8').endsWith(' xyz\n') || fs.readFileSync(file, 'utf8').endsWith(' xyz'), true)
  }),
  test('a killed app gets its draft back', async ({ launch }) => {
    const one = await launch()
    await toEnd(one.page); await one.page.keyboard.type(' unsaved words')
    await new Promise(r => setTimeout(r, 6500)) // Chromium writes local storage to disk every few seconds
    const { pid } = one.app.process()
    one.app.process().kill('SIGKILL')
    await until(() => { try { process.kill(pid!, 0); return false } catch { return true } }, 'process gone')
    const two = await launch()
    eq((await text(two.page)).includes(' unsaved words'), true)
  }),
  test('a restart brings back all windows, their places and unsaved text', async ({ dir, file, launch }) => {
    const other = path.join(dir, 'other.md'), closed = path.join(dir, 'closed.md')
    const words = (n: number) => Array.from({ length: n }, (_, i) => `Paragraph ${i} has a few words, ${'and then some more '.repeat(i % 7)}until it ends.`).join('\n\n')
    fs.writeFileSync(file, words(900).replace('Paragraph 700 ', '<div style="height:300px">tall</div>\n\nParagraph 700 '))
    fs.writeFileSync(other, words(40))
    fs.writeFileSync(closed, 'not coming back')
    const quit = async (app: ElectronApplication) => {
      const gone = app.waitForEvent('close')
      await app.evaluate(({ app }) => { app.quit() }).catch(() => {})
      await gone
    }
    type Seen = { text: string; anchor: number; head: number; top: number; y: number; bounds: unknown }
    const look = async (app: ElectronApplication, page: Page): Promise<Seen> => ({
      ...await page.evaluate(() => {
        const v = foolscap.view, r = v.scrollDOM.getBoundingClientRect(), pos = v.posAtCoords({ x: r.left + r.width / 2, y: r.top + 60 }, false)
        const { anchor, head } = v.state.selection.main
        return { text: v.state.doc.toString(), anchor, head, top: pos, y: v.coordsAtPos(pos)!.top }
      }),
      bounds: await (await app.browserWindow(page)).evaluate((w: Electron.BrowserWindow) => w.getBounds()),
    })
    const settled = (page: Page) => page.waitForFunction(() => { const l = foolscap.view.state.field(foolscap.layoutField); return !l.pending && !l.loose })
    const { app, page } = await launch(file)
    const open = async (f?: string) => {
      const next = app.waitForEvent('window')
      await app.evaluate(({ app, Menu }, f) => { f ? app.emit('open-file', { preventDefault() {} }, f) : Menu.getApplicationMenu()!.items.find(i => i.label === 'File')!.submenu!.items[0].click() }, f)
      const p = await next
      await p.waitForFunction(() => window.foolscap)
      return p
    }
    const second = await open(other), third = await open(closed), untitled = await open()
    await untitled.locator('.cm-content').press('End'); await untitled.keyboard.type('kept without asking')
    await (await app.browserWindow(third)).evaluate((w: Electron.BrowserWindow) => w.close())
    await until(() => app.windows().length === 3, 'one window closed')
    let x = 40
    for (const p of [page, second, untitled]) { x += 50; await (await app.browserWindow(p)).evaluate((w: Electron.BrowserWindow, x) => w.setBounds({ x, y: x - 30, width: 700 + x, height: 500 + x }), x) }
    await settled(page)
    await page.evaluate(() => {
      const v = foolscap.view, at = v.state.doc.toString().indexOf('Paragraph 300 ')
      v.dispatch({ selection: { anchor: at, head: at + 9 } })
      v.scrollDOM.scrollTop = v.scrollDOM.scrollHeight * 0.8
    })
    await second.evaluate(() => { foolscap.view.dispatch({ selection: { anchor: 200 } }); foolscap.view.scrollDOM.scrollTop = 333 })
    await new Promise(r => setTimeout(r, 400))
    const before = await Promise.all([page, second, untitled].map(p => look(app, p)))
    await answer(app, 'showMessageBox', { response: 1 }) // asking would keep the app open
    await quit(app)

    const again = await launch()
    await until(() => again.app.windows().length === 3, 'three windows')
    const find = async (whole: string) => { for (const p of again.app.windows()) { await p.waitForFunction(() => window.foolscap); if (await text(p) === whole) return p } throw new Error('no window with ' + whole.slice(-60)) }
    for (const b of before) {
      const p = await find(b.text)
      await settled(p)
      await new Promise(r => setTimeout(r, 300))
      const now = await look(again.app, p)
      ok(Math.abs(now.y - b.y) <= 1, `scrolled to ${now.y}, not ${b.y}`)
      eq({ ...now, text: '', y: 0 }, { ...b, text: '', y: 0 }, 'restored')
    }
    // With the cursor in an HTML block out of sight, whose source opens without scrolling there.
    const long = await find(before[0].text)
    await long.evaluate(() => {
      const v = foolscap.view
      v.focus()
      v.dispatch({ selection: { anchor: v.state.doc.toString().indexOf('tall') } })
      setTimeout(() => { v.scrollDOM.scrollTop = v.scrollDOM.scrollHeight * 0.3 }, 100)
    })
    await new Promise(r => setTimeout(r, 600))
    const inBlock = await look(again.app, long)
    // A file from the command line opens on top of those, and a missing one says so.
    await quit(again.app)
    fs.rmSync(other)
    const last = await launch(closed)
    await until(() => last.app.windows().length === 4, 'four windows')
    await new Promise(r => setTimeout(r, 300))
    for (const p of last.app.windows()) {
      await p.waitForFunction(() => window.foolscap)
      if (await text(p) !== inBlock.text) continue
      await p.bringToFront(); await settled(p); await new Promise(r => setTimeout(r, 400))
      const now = await look(last.app, p)
      eq([now.anchor, now.top], [inBlock.anchor, inBlock.top], 'in a block')
    }
    const texts = await Promise.all(last.app.windows().map(async p => { await p.waitForFunction(() => window.foolscap); return await text(p) + '|' + await p.locator('#notice').innerText() }))
    ok(texts.some(t => t.startsWith('not coming back')) && texts.some(t => t.includes('Couldn’t open other.md')), texts.map(t => t.slice(-80)).join('\n'))
  }),
  test('document windows draw their own frame', async ({ file, launch }) => {
    fs.writeFileSync(file, 'text')
    const { app, page } = await launch(file)
    const win = await app.browserWindow(page)
    eq(await page.locator('#caption-name').innerText(), 'note.md')
    const alpha = () => win.evaluate(async (w: Electron.BrowserWindow) => {
      const image = await w.webContents.capturePage(), { width, height } = image.getSize(), b = image.toBitmap()
      return [[width - 1, 0], [0, height - 1], [width - 2, height - 2], [width >> 1, height >> 1]].map(([x, y]) => b[(y * width + x) * 4 + 3])
    })
    let a = await alpha()
    eq([a[0], a[1], a[2] > 0 && a[2] < 128, a[3]], [0, 0, true, 255], 'shadow')
    // The corner makes the window larger.
    const size = () => win.evaluate((w: Electron.BrowserWindow) => w.getSize())
    await win.evaluate((w: Electron.BrowserWindow) => w.setBounds({ x: 0, y: 0, width: 600, height: 500 }))
    await until(async () => (await size())[0] === 600 && await page.evaluate(() => innerWidth === 600), 'smaller')
    await page.locator('#grip').evaluate((g: HTMLElement) => {
      g.setPointerCapture = () => {}
      g.dispatchEvent(new PointerEvent('pointerdown', { screenX: 590, screenY: 490 }))
      g.dispatchEvent(new PointerEvent('pointermove', { screenX: 620, screenY: 510 }))
      g.dispatchEvent(new PointerEvent('lostpointercapture'))
    })
    await until(async () => JSON.stringify(await size()) === '[630,520]', 'larger')
    // Full screen has neither frame nor shadow.
    await win.evaluate((w: Electron.BrowserWindow) => { w.isFullScreen = () => true; w.emit('enter-full-screen') })
    await page.locator('.filled').waitFor()
    a = await alpha()
    eq(a, [255, 255, 255, 255], 'filled')
    await toEnd(page); await page.keyboard.type('!')
    const gone = app.waitForEvent('close')
    await page.locator('#close-window').click()
    await gone
    eq(fs.readFileSync(file, 'utf8'), 'text!', 'saved by the close button')
  }),
  test('windows open on the screen, and their title bars stay in reach', async ({ launch }) => {
    const { app, menu } = await launch()
    const all = () => app.evaluate(({ BrowserWindow, screen }) => ({ a: screen.getPrimaryDisplay().workArea, list: BrowserWindow.getAllWindows().map(w => w.getBounds()) }))
    // A new window is as large as the last one, and next to it even where that leaves no room to the right.
    const cascade = async (from: number[], to: number[]) => {
      await app.evaluate(({ BrowserWindow }, [x, y, width, height]) => BrowserWindow.getAllWindows()[0].setBounds({ x, y, width, height }), from)
      await new Promise(r => setTimeout(r, 200))
      await menu('New')
      const got = await app.evaluate(async ({ BrowserWindow }) => {
        const list = BrowserWindow.getAllWindows(), w = list.find(w => w.id === Math.max(...list.map(w => w.id)))!, { x, y, width, height } = w.getBounds()
        // Chromium can crash when a window goes away while it is still loading.
        for (let i = 0; i < 100 && (!w.isVisible() || w.webContents.isLoading()); i++) await new Promise(r => setTimeout(r, 50))
        w.destroy()
        return [x, y, width, height]
      })
      eq(got, to, 'after ' + from)
      await new Promise(r => setTimeout(r, 200))
    }
    const { a: s } = await all(), right = s.x + s.width, bottom = s.y + s.height
    await cascade([200, 100, 700, 500], [224, 124, 700, 500])
    await cascade([right - 710, 100, 700, 500], [right - 700, 124, 700, 500])
    await cascade([200, bottom - 710, 700, 700], [224, bottom - 686, 700, 686])
    await cascade([200, bottom - 510, 700, 500], [224, s.y, 700, 500])
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setBounds({ x: 100, y: 60, width: 900, height: 900 }))
    for (let i = 0; i < 25; i++) await menu('New')
    await until(async () => (await all()).list.length === 26, 'windows')
    const { a, list } = await all()
    ok(list.every(b => b.x >= a.x && b.y >= a.y && b.x + b.width <= a.x + a.width && b.y + b.height <= a.y + a.height && b.height >= 600), JSON.stringify({ a, list }))
    // Without a window manager the focus comes late, so some start from the same window.
    ok(new Set(list.map(b => `${b.x} ${b.y}`)).size > 8, 'in different places')
    for (const [x, y, wantX, wantY] of [[50, -70, 50, a.y], [50, a.y + a.height + 90, 50, a.y + a.height - 40], [-2000, 80, 100 - 700, 80]]) {
      await app.evaluate(({ BrowserWindow }, [x, y]) => BrowserWindow.getAllWindows()[0].setBounds({ x, y, width: 700, height: 500 }), [x, y])
      await until(async () => { const b = (await all()).list[0]; return b.x === wantX && b.y === wantY && b.width === 700 && b.height === 500 }, `back from ${x}, ${y}`)
    }
  }),
  test('one settings window serves all documents', async ({ dir, file, launch }) => {
    const other = path.join(dir, 'other.md')
    fs.writeFileSync(file, '"One" -- two')
    fs.writeFileSync(other, '"Three"')
    const { app, page, menu } = await launch(file)
    let next = app.waitForEvent('window')
    await app.evaluate(({ app }, f) => { app.emit('open-file', { preventDefault() {} }, f) }, other)
    const second = await next
    await second.waitForFunction(() => window.foolscap)
    next = app.waitForEvent('window')
    await page.locator('#setup').click()
    const settings = await next, win = await app.browserWindow(settings)
    const bounds = () => win.evaluate((w: Electron.BrowserWindow) => ({ ...w.getBounds(), visible: w.isVisible() }))
    const form = () => settings.locator('#panel').evaluate((e: HTMLElement) => ({ width: e.offsetWidth + 5, height: e.offsetHeight + 5 }))
    const fits = async () => { const a = await bounds(), b = await form(); return a.visible && a.width === b.width && Math.abs(a.height - b.height) <= 1 }
    await until(fits, 'as large as its contents')
    const { height } = await bounds()
    await settings.locator('#paper').selectOption('custom')
    await until(async () => (await bounds()).height > height && await fits(), 'grows with its contents')
    // The corner of the shadow is see-through, and the title bar is not.
    const pixels = await win.evaluate(async (w: Electron.BrowserWindow) => {
      const image = await w.webContents.capturePage(), { width, height } = image.getSize(), b = image.toBitmap()
      const at = (x: number, y: number) => b[(y * width + x) * 4 + 3]
      return [at(width - 1, 0), at(0, height - 1), at(width - 2, height - 2), at(20, 10)]
    })
    eq([pixels[0], pixels[1], pixels[2] > 0 && pixels[2] < 128, pixels[3]], [0, 0, true, 255], 'transparent')

    // Both documents follow, and keep a zoom of their own.
    const width = (p: Page) => p.evaluate(() => Math.round(document.querySelector<HTMLElement>('.typo')!.offsetWidth))
    await second.locator('#zoom-in').click()
    const zoom = await second.locator('#percent').innerText()
    await settings.locator('#paper').selectOption('a5')
    await until(async () => await width(page) === 559 && await width(second) === 559, 'both are A5')
    eq(await second.locator('#percent').innerText(), zoom, 'zoom')
    ok(await page.locator('#percent').innerText() !== zoom || zoom === '100%', 'zoom of the other')
    eq(await settings.evaluate(() => { const s = JSON.parse(localStorage['foolscap.settings']); return [s.paper, typeof s.zoom] }), ['a5', 'string'], 'stored')

    // The buttons work on the document used last.
    const use = async (p: Page) => { await (await app.browserWindow(p)).evaluate((w: Electron.BrowserWindow) => { w.focus(); w.emit('focus') }) }
    await use(page)
    await settings.evaluate(() => dispatchEvent(new Event('focus')))
    await settings.locator('#smarten').click()
    await until(async () => (await settings.locator('#converted').innerText()).startsWith('3 places'), 'converted')
    eq([await text(page), await text(second)], ['“One” – two', '"Three"'])

    // Asking again, from anywhere, shows the same window.
    await second.locator('#setup').click(); await menu('Settings…')
    await new Promise(r => setTimeout(r, 400))
    eq(app.windows().length, 3, 'windows')
    // It opens where it was left.
    await win.evaluate((w: Electron.BrowserWindow) => { w.setPosition(222, 33) })
    await until(async () => (await bounds()).x === 222, 'moved')
    await settings.locator('#keys').press('Escape').catch(() => {}) // it is gone before the key is released
    await until(() => app.windows().length === 2, 'closed')
    next = app.waitForEvent('window')
    await second.locator('#setup').click()
    const again = await app.browserWindow(await next)
    await until(() => again.evaluate((w: Electron.BrowserWindow) => w.isVisible()), 'shown')
    const { x, y } = await again.evaluate((w: Electron.BrowserWindow) => w.getBounds())
    eq([x, y], [222, 33])
    // On its own it does not keep the app running.
    const gone = app.waitForEvent('close')
    for (const p of [page, second]) await (await app.browserWindow(p)).evaluate((w: Electron.BrowserWindow) => { w.close() }).catch(() => {})
    await gone
  }),
  test('one outline window follows the document in use', async ({ dir, file, launch }) => {
    const other = path.join(dir, 'other.md')
    fs.writeFileSync(file, '# One\n\ntext\n\n## Two\n\nmore')
    fs.writeFileSync(other, '# Three')
    const { app, page, menu } = await launch(file)
    // The window hides while another app is in use, and the other tests are such apps.
    const alone = (a: typeof app) => a.evaluate(async ({ app }) => {
      app.removeAllListeners('browser-window-blur')
      await new Promise(r => setTimeout(r, 300)) // for one that is on its way
      app.emit('browser-window-focus')
    })
    await alone(app)
    let next = app.waitForEvent('window')
    await page.locator('#outline-button').click()
    const outline = await next, win = await app.browserWindow(outline)
    const rows = () => outline.locator('#outline-list > div > :first-child').allTextContents()
    const shows = (want: string[], what: string) => until(async () => JSON.stringify(await rows()) === JSON.stringify(want), what)
    await shows(['One', 'Two'], 'headings')
    await until(() => win.evaluate((w: Electron.BrowserWindow) => w.isVisible() && w.isAlwaysOnTop()), 'visible')
    eq(await page.locator('#outline-button').getAttribute('aria-pressed'), 'true')
    await toEnd(page); await page.keyboard.type('\n\n# New')
    await shows(['One', 'Two', 'New'], 'typing')
    await outline.locator('#outline-list > div').nth(1).click()
    await until(async () => await page.evaluate(() => foolscap.view.state.selection.main.head) === 16, 'jump')

    // Another document, and back.
    next = app.waitForEvent('window')
    await app.evaluate(({ app }, f) => { app.emit('open-file', { preventDefault() {} }, f) }, other)
    const second = await next
    await second.waitForFunction(() => window.foolscap)
    await shows(['Three'], 'the new document')
    eq(await second.locator('#outline-button').getAttribute('aria-pressed'), 'true')
    await (await app.browserWindow(page)).evaluate((w: Electron.BrowserWindow) => { w.focus(); w.emit('focus') })
    await shows(['One', 'Two', 'New'], 'the first again')

    // Closed and opened from the menu, it is where it was.
    await win.evaluate((w: Electron.BrowserWindow) => w.setBounds({ x: 333, y: 44, width: 260, height: 300 }))
    await new Promise(r => setTimeout(r, 300))
    await outline.locator('#close-outline').click().catch(() => {})
    await until(async () => await second.locator('#outline-button').getAttribute('aria-pressed') === 'false', 'closed')
    next = app.waitForEvent('window')
    await menu('Outline')
    const again = await app.browserWindow(await next)
    const bounds = (w: Electron.BrowserWindow) => w.getBounds()
    eq(await again.evaluate(bounds), { x: 333, y: 44, width: 260, height: 300 })
    // The next start brings it back.
    await until(() => again.evaluate((w: Electron.BrowserWindow) => w.isVisible()), 'shown')
    const gone = app.waitForEvent('close')
    await app.evaluate(({ app }) => { app.quit() }).catch(() => {})
    await gone
    const { app: last } = await launch()
    await until(() => last.windows().length === 3, 'three windows')
    const back = last.windows().find(p => p.url().endsWith('#outline'))!
    eq(await (await last.browserWindow(back)).evaluate(bounds), { x: 333, y: 44, width: 260, height: 300 })
    // On its own it does not keep the app running.
    // A page can only answer the request to close once it has started.
    for (const p of last.windows()) if (p !== back) await p.waitForFunction(() => window.foolscap)
    const end = last.waitForEvent('close')
    for (const p of last.windows()) if (p !== back) await (await last.browserWindow(p)).evaluate((w: Electron.BrowserWindow) => { w.close() }).catch(() => {})
    await end
  }),
  test('the Window menu lists the open documents', async ({ dir, file, launch }) => {
    const twin = path.join(dir, 'sub', 'note.md'), other = path.join(dir, 'this & that.md')
    fs.mkdirSync(path.dirname(twin))
    for (const f of [file, twin, other]) fs.writeFileSync(f, 'text')
    const { app, page, menu } = await launch(file)
    const list = () => app.evaluate(({ Menu }) => Menu.getApplicationMenu()!.items.find(i => i.label === 'Window')!.submenu!.items.filter(i => i.type === 'checkbox').map(i => (i.checked ? '*' : '') + i.label))
    const shows = async (want: string[], what: string) => {
      try { await until(async () => JSON.stringify(await list()) === JSON.stringify(want), what) }
      catch (e) { throw new Error(`${(e as Error).message}, got ${JSON.stringify(await list())}`) }
    }
    const open = async (f: string) => {
      const next = app.waitForEvent('window')
      await app.evaluate(({ app }, f) => { app.emit('open-file', { preventDefault() {} }, f) }, f)
      const p = await next
      await p.waitForFunction(() => window.foolscap)
      const win = await app.browserWindow(p)
      // Without a window manager the focus comes late, or not at all.
      await win.evaluate((w: Electron.BrowserWindow) => { w.focus(); w.emit('focus') })
      return win
    }
    await shows(['*note.md'], 'one document')
    const second = await open(other)
    await shows(['note.md', '*this && that.md'], 'two documents')
    const third = await open(twin), folder = path.basename(dir)
    await shows([`note.md – ${folder}`, 'this && that.md', '*note.md – sub'], 'the same name twice')

    // Choosing one brings it to the front, and choosing it again keeps its check mark.
    const first = await app.browserWindow(page)
    await first.evaluate((w: Electron.BrowserWindow) => { const show = w.show; w.show = () => { show.call(w); w.emit('focus') } })
    for (let i = 0; i < 2; i++) {
      await menu(`note.md – ${folder}`)
      await shows([`*note.md – ${folder}`, 'this && that.md', 'note.md – sub'], 'chosen')
    }
    // The settings are not a document.
    const next = app.waitForEvent('window')
    await page.locator('#setup').click()
    await next
    await third.evaluate((w: Electron.BrowserWindow) => w.close())
    await shows(['*note.md', 'this && that.md'], 'one closed')
    await second.evaluate((w: Electron.BrowserWindow) => w.close())
    await shows(['*note.md'], 'another closed')
    // Saving under another name.
    const renamed = path.join(dir, 'renamed.md')
    await answer(app, 'showSaveDialog', { canceled: false, filePath: renamed })
    await first.evaluate((w: Electron.BrowserWindow) => { w.webContents.send('command', 'saveAs') })
    await shows(['*renamed.md'], 'renamed')
  }),
  test('a right click offers copying and corrections', async ({ file, launch }) => {
    fs.writeFileSync(file, 'one mistaek two')
    const { app, page } = await launch(file)
    // Keeps the menu instead of showing it, as nothing could close it.
    await app.evaluate(({ Menu }) => { Menu.prototype.popup = function (this: Electron.Menu) { Object.assign(globalThis, { shown: this }) } })
    const items = () => app.evaluate(() => (globalThis as unknown as { shown?: Electron.Menu }).shown?.items.filter(i => i.type !== 'separator' && i.enabled).map(i => i.role ?? i.label) ?? [])
    const pick = (what: string) => app.evaluate(({ BrowserWindow }, what) => {
      const win = BrowserWindow.getAllWindows()[0]
      ;(globalThis as unknown as { shown: Electron.Menu }).shown.items.find(i => i.role === what || i.label === what)!.click({}, win, win.webContents)
    }, what)
    const at = await page.evaluate(() => {
      const v = foolscap.view
      v.focus(); v.dispatch({ selection: { anchor: 4, head: 11 } })
      const c = v.coordsAtPos(7)!
      return { x: c.left, y: (c.top + c.bottom) / 2 }
    })
    await page.mouse.click(at.x, at.y, { button: 'right' })
    await until(async () => (await items()).includes('copy'), 'menu')
    eq(await page.evaluate(() => { const { from, to } = foolscap.view.state.selection.main; return [from, to] }), [4, 11], 'selection')
    await pick('copy')
    await until(async () => await app.evaluate(({ clipboard }) => clipboard.readText()) === 'mistaek', 'copied')
    // There is no dictionary here, so the misspelling is made up.
    const calls = await app.evaluate(({ BrowserWindow }) => {
      const page = BrowserWindow.getAllWindows()[0].webContents, calls: string[] = []
      page.replaceMisspelling = async s => { calls.push('replace ' + s) }
      page.session.addWordToSpellCheckerDictionary = s => { calls.push('learn ' + s); return true }
      page.emit('context-menu', {}, { isEditable: true, misspelledWord: 'mistaek', dictionarySuggestions: ['mistake'], selectionText: 'mistaek', editFlags: { canCopy: true } })
      for (const i of (globalThis as unknown as { shown: Electron.Menu }).shown.items) if (/^(mistake|Learn Spelling|Add to Dictionary)$/.test(i.label)) i.click()
      return calls
    })
    eq(calls, ['replace mistake', 'learn mistaek'])
  }),
  test('exports a PDF, resolves relative images, refuses other files', async ({ dir, file, launch }) => {
    fs.writeFileSync(path.join(dir, 'pic.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="40"><rect width="80" height="40"/></svg>')
    fs.writeFileSync(file, 'one\n\n![alt](pic.svg)\n\n\\newpage\n\ntwo')
    const { app, page, menu } = await launch(file)
    await page.locator('.box img').waitFor()
    eq(await page.locator('.box img').evaluate((i: HTMLImageElement) => [i.naturalWidth, i.getBoundingClientRect().height]), [80, 40])
    const pdf = path.join(dir, 'out.pdf')
    await answer(app, 'showSaveDialog', { canceled: false, filePath: pdf })
    await menu('Export as PDF…')
    await until(() => fs.existsSync(pdf) && fs.statSync(pdf).size > 1000, 'pdf')
    const s = fs.readFileSync(pdf, 'latin1')
    eq((s.match(/\/Type\s*\/Page\b(?!s)/g) ?? []).length, 2, 'pages')
    eq(await page.evaluate(() => desktop!.read('/etc/hostname').then(() => 'read', () => 'refused')), 'refused')
  }),
  test('links lead to other files of the vault, and are suggested after [[', async ({ dir, launch }) => {
    const put = (f: string, t: string) => { const to = path.join(dir, 'vault', f); fs.mkdirSync(path.dirname(to), { recursive: true }); fs.writeFileSync(to, t); return to }
    put('.obsidian/app.json', '{}')
    put('People/Katherine Read.md', '# Katherine\n\n' + 'A line.\n\n'.repeat(80) + '## Presents\n\nPower bank.')
    put('People/notes.md', 'about people'); put('Work/notes.md', 'about work')
    const day = put('journals/day.md', 'I gave [[Katherine Read|Katherine]] a thing. See [[Nobody]] and [[katherine read#Presents|these]].\n\n<div>box</div>\n\nEnd')
    fs.writeFileSync(path.join(dir, 'outside.md'), 'secret')
    const { app, page } = await launch(day)
    await page.locator('.t-wiki.broken').waitFor()
    eq(await page.locator('.t-wiki').allInnerTexts(), ['Katherine', 'Nobody', 'these'])
    const next = app.waitForEvent('window')
    await page.locator('.t-wiki').first().click()
    const linked = await next
    await linked.waitForFunction(() => window.foolscap)
    ok((await text(linked)).startsWith('# Katherine'), 'the linked file opens')
    // To a heading, in the window that is open already.
    await page.locator('.t-wiki').nth(2).click()
    await until(() => linked.evaluate(() => { const v = foolscap.view; return v.state.doc.lineAt(v.state.selection.main.head).text === '## Presents' && v.scrollDOM.scrollTop > 1000 }), 'at the heading')
    eq(app.windows().length, 2)
    await page.locator('.t-wiki.broken').click()
    ok((await page.locator('#notice').innerText()).includes('There is no file “Nobody”'), 'says that the file is missing')
    eq(app.windows().length, 2)

    const list = page.locator('.cm-tooltip-autocomplete li')
    await toEnd(page); await page.keyboard.type(' [[kath'); await list.first().waitFor()
    eq(await list.allInnerTexts().then(a => a.map(t => t.replace(/\s+/g, ' '))), ['Katherine Read People'])
    await page.keyboard.press('Enter'); await page.keyboard.type(', [[no'); await list.nth(1).waitFor()
    // Two files have this name, so the link says which.
    await page.keyboard.press('ArrowDown'); await page.keyboard.press('Tab'); await page.keyboard.type('.')
    ok(/End \[\[Katherine Read\]\], \[\[(People|Work)\/notes\]\]\.$/.test(await text(page)), (await text(page)).slice(-60))
    // Files that have come since are found when the window is used again.
    put('Nobody.md', 'somebody')
    await page.evaluate(() => dispatchEvent(new Event('focus')))
    await until(async () => await page.locator('.t-wiki.broken').count() === 0, 'found the new file')
    // In the source of a box too, where Escape first closes the list only.
    await page.evaluate(() => { const v = foolscap.view; v.dispatch({ selection: { anchor: v.state.doc.toString().indexOf('box') + 3 } }) })
    await page.locator('.source-box').waitFor()
    await page.keyboard.type(' [[kat'); await list.first().waitFor()
    await page.keyboard.press('Escape'); await list.first().waitFor({ state: 'detached' })
    eq(await page.locator('.source-box').count(), 1, 'the box is still open')
    const refused = await page.evaluate(async () => [
      (await desktop!.notes(['../outside.md']))[0].text,
      await desktop!.follow('../outside.md', '').then(() => 'opened', () => 'refused'),
    ])
    eq(refused, [null, 'refused'])
  }),
  test('embedded notes and pictures read as one document', async ({ dir, launch }) => {
    const put = (f: string, t: string | Buffer) => { const to = path.join(dir, 'vault', f); fs.mkdirSync(path.dirname(to), { recursive: true }); fs.writeFileSync(to, t); return to }
    put('.obsidian/app.json', '{}')
    put('attachments/Shot 1@2x.png', fs.readFileSync('build/icon.png'))
    const volume = (n: number) => `---\ntags: x\n---\n# Volume ${n}\n\n` + Array.from({ length: 60 }, (_, i) => `Day ${i} of volume ${n}. ` + 'It rained and we stayed at home. '.repeat(1 + i * n % 5)).join('\n\n') + `\n\n## End of ${n}\n\nLast words.[^1]\n\n![[Shot 1@2x.png|100]]\n\n[^1]: Note of volume ${n}.\n`
    for (const n of [1, 2, 3]) put(`journals/2014-${n}.md`, volume(n))
    const master = put('All.md', '# Journals\n\n![[2014-1]]\n\n![[2014-2]]\n\n![[2014-3#End of 3]]\n\n![[All]]\n\n![[Gone]]\n\nAfter all.')
    const { app, page, menu } = await launch(master)
    const settled = () => page.waitForFunction(() => { const l = foolscap.view.state.field(foolscap.layoutField); return l.units.some(u => u.text.startsWith('Last words')) && !l.pending && !l.loose })
    await settled()
    const pictures = () => page.evaluate(() => [...document.querySelectorAll<HTMLImageElement>('.embed img')].map(i => [i.naturalWidth > 0, i.clientWidth]))
    const state = () => page.evaluate(() => {
      const v = foolscap.view, l = v.state.field(foolscap.layoutField)
      return { all: l.units.map(u => u.text).join('\n'), pages: l.breaks.length + 1, notes: l.notes.length, top: v.scrollDOM.scrollTop, head: v.state.selection.main.head }
    })
    let s = await state()
    ok(s.all.includes('Day 59 of volume 1') && s.all.includes('Day 59 of volume 2') && !s.all.includes('Day 1 of volume 3') && !s.all.includes('tags:'), 'whole notes, or the part asked for')
    eq(s.notes, 3, 'footnotes')
    ok(s.pages > 5, `${s.pages} pages`)
    ok((await page.locator('.embed').count()) >= 1, 'drawn')
    // What is drawn is as high as what was laid out, from the first page to the last.
    for (let y = 0; y < s.pages * 1150; y += 700) {
      await page.evaluate(y => { foolscap.view.scrollDOM.scrollTop = y }, y)
      await new Promise(r => setTimeout(r, 60))
      const off = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('.embed-text')].map(t => [...t.children].reduce((n, c) => n + c.getBoundingClientRect().height, 0) / foolscap.view.scaleY - parseFloat(t.style.height)).filter(d => Math.abs(d) > 0.6))
      eq(off, [], `heights at ${y}`)
    }
    const shown = await page.evaluate(() => foolscap.view.contentDOM.innerText)
    ok(shown.includes('contains this text itself') && shown.includes('There is no file “Gone”'), 'says what cannot be shown')
    ok((await pictures()).length > 0 && (await pictures()).every(([loaded, w]) => loaded && w === 100), JSON.stringify(await pictures()))

    // The outline leads into an embedded note.
    const next = app.waitForEvent('window')
    await page.locator('#outline-button').click()
    const outline = await next
    await outline.locator('#outline-list > div').filter({ hasText: 'End of 2' }).click()
    const heading = () => page.evaluate(() => { const h = [...document.querySelectorAll('.embed .u-h2')].find(e => e.textContent === 'End of 2'), v = foolscap.view.scrollDOM.getBoundingClientRect(); return h ? h.getBoundingClientRect().top - v.top : -1 })
    await until(async () => { const y = await heading(); return y >= 0 && y < 120 }, 'heading at the top')
    const before = await heading()
    ok(!/Page 1 of/.test(await page.locator('#count').innerText()), 'page on screen')

    // A change in an embedded file shows, and what is being read stays where it is.
    put('journals/2014-1.md', volume(1).replace('Day 3 of', 'Changed. '.repeat(400) + 'Day 3 of'))
    await page.evaluate(() => dispatchEvent(new Event('focus')))
    await until(async () => (await state()).all.includes('Changed.'), 'reread'); await settled()
    await new Promise(r => setTimeout(r, 300))
    ok(Math.abs(await heading() - before) <= 2, `moved from ${before} to ${await heading()}`)

    // Printing has the same pages.
    const pdf = path.join(dir, 'out.pdf')
    await answer(app, 'showSaveDialog', { canceled: false, filePath: pdf })
    await (await app.browserWindow(page)).evaluate((w: Electron.BrowserWindow) => w.focus())
    await menu('Export as PDF…')
    await until(() => fs.existsSync(pdf) && fs.statSync(pdf).size > 1000, 'pdf')
    s = await state()
    eq((fs.readFileSync(pdf, 'latin1').match(/\/Type\s*\/Page\b/g) ?? []).length, s.pages, 'printed pages')

    // The link opens in a box, and Escape neither scrolls nor opens the next one.
    await page.evaluate(() => { foolscap.view.scrollDOM.scrollTop = 0 })
    await page.locator('.embed > .ghost-tag').first().click()
    await page.locator('.source-box').waitFor()
    ok((await page.locator('.source-box').innerText()).includes('![[2014-1]]'), 'source')
    await page.keyboard.press('Escape'); await new Promise(r => setTimeout(r, 200))
    eq([await page.locator('.source-box').count(), (await state()).top], [0, 0], 'closed')
    eq(fs.readFileSync(master, 'utf8').split('![[').length, 6, 'the file is as it was')

    // The same place in the middle of an embedded note after a restart.
    const place = (p: Page) => p.evaluate(() => { const r = foolscap.view.scrollDOM.getBoundingClientRect(), e = [...document.querySelectorAll('.embed .u-p')].find(e => e.getBoundingClientRect().top > r.top + 5)!; return [e.textContent!.slice(0, 20), Math.round(e.getBoundingClientRect().top - r.top)] })
    await page.evaluate(() => { foolscap.view.scrollDOM.scrollTop = 6000 }); await new Promise(r => setTimeout(r, 500))
    const was = await place(page), gone = app.waitForEvent('close')
    await app.evaluate(({ app }) => { app.quit() }).catch(() => {})
    await gone
    const again = await launch()
    await again.page.waitForFunction(() => { const l = foolscap.view.state.field(foolscap.layoutField); return l.units.length > 100 && !l.pending && !l.loose })
    await new Promise(r => setTimeout(r, 400))
    const now = await place(again.page)
    ok(now[0] === was[0] && Math.abs(+now[1] - +was[1]) <= 2, `restored ${now}, not ${was}`)
  }),
  test('opens files dropped on the Dock icon, and each only once', async ({ dir, file, launch }) => {
    const other = path.join(dir, 'other one.md')
    fs.writeFileSync(file, 'first')
    fs.writeFileSync(other, 'second')
    // Linux desktops pass an address, with the space encoded.
    const { app } = await launch(pathToFileURL(file).href)
    // macOS reports a drop on the Dock icon with this event.
    const drop = (f: string) => app.evaluate(({ app }, f) => { app.emit('open-file', { preventDefault() {} }, f) }, f)
    const next = app.waitForEvent('window')
    await drop(other)
    const page = await next
    await page.waitForFunction(() => window.foolscap)
    eq(await text(page), 'second')
    await drop(other); await drop(file)
    await new Promise(r => setTimeout(r, 500))
    eq(app.windows().length, 2, 'windows')
  }),
  test('uploads dropped pictures to B2 and puts their HTML in the text', async ({ dir, file, launch }) => {
    fs.writeFileSync(file, 'First paragraph.\n\nSecond paragraph.')
    const { app, page } = await launch(file)
    // Stands in for B2 and Claude, and records what they are sent.
    await app.evaluate(({ safeStorage }) => {
      safeStorage.setUsePlainTextEncryption?.(true) // there is no keychain on a test machine
      const sent: { url: string; type: string; cache: string; size: number }[] = [], stored = new Map<string, ArrayBuffer>()
      let hiccup = true
      Object.assign(globalThis, { sent, fetch: async (input: string | URL | Request, init?: RequestInit) => {
        const url = new URL(input instanceof Request ? input.url : input), headers = new Headers(init?.headers)
        if (url.hostname === 'api.backblazeb2.com') {
          return headers.get('authorization') === 'Basic ' + Buffer.from('id:secret').toString('base64')
            ? Response.json({ apiInfo: { storageApi: { s3ApiUrl: 'https://s3.eu-central-003.backblazeb2.com', bucketName: null, capabilities: ['writeFiles'] } } })
            : new Response('', { status: 401 })
        }
        if (url.hostname === 'api.anthropic.com') return Response.json({ type: 'message', role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text: '{"alt":"A \\"red\\" field"}' }], usage: {} })
        if (init?.method !== 'PUT') return new Response(stored.get(url.pathname.slice(1)))
        if (hiccup) { hiccup = false; return new Response('busy', { status: 503 }) }
        const body = init.body as ArrayBuffer
        stored.set(url.pathname.replace('/pictures/', ''), body)
        sent.push({ url: url.href, type: headers.get('content-type')!, cache: headers.get('cache-control')!, size: body.byteLength })
        return new Response('')
      } })
    })
    await app.context().route('https://files.example/**', r => r.abort())
    const drop = () => page.evaluate(async () => {
      const c = new OffscreenCanvas(900, 600), g = c.getContext('2d')!
      g.fillStyle = '#c33'; g.fillRect(0, 0, 900, 600)
      const data = new DataTransfer()
      data.items.add(new File([await c.convertToBlob({ type: 'image/jpeg' })], 'Red Field.jpg', { type: 'image/jpeg' }))
      const at = foolscap.view.coordsAtPos(12)!, init = { dataTransfer: data, clientX: at.left, clientY: at.top + 4, bubbles: true, cancelable: true }
      foolscap.view.contentDOM.dispatchEvent(new DragEvent('dragover', init))
      foolscap.view.contentDOM.dispatchEvent(new DragEvent('drop', init))
    })
    await drop()
    const opened = app.waitForEvent('window')
    await page.getByRole('button', { name: 'Enter them' }).click()
    const settings = await opened
    const field = settings.locator('#keys'), says = settings.locator('#key-status')
    await until(() => field.evaluate(e => e === document.activeElement), 'the field for the keys has the cursor')
    eq(await field.evaluate(e => getComputedStyle(e).outlineStyle), 'dotted')
    await field.fill('export B2_APPLICATION_KEY_ID=id\nB2_APPLICATION_KEY="wrong"\nBUCKET_NAME=pictures\nBUCKET_URL=https://files.example')
    await settings.locator('#store-keys').click()
    await until(async () => (await says.innerText()).includes('didn’t accept'), 'a wrong key is reported')
    await field.fill('B2_APPLICATION_KEY=secret\nANTHROPIC_API_KEY=sk-test')
    await settings.locator('#store-keys').click()
    await until(async () => (await says.innerText()).includes('bucket pictures'), 'keys stored')
    eq(await field.inputValue(), '')
    ok(!JSON.stringify(await page.evaluate(() => [desktop!.keys(), { ...localStorage }])).includes('secret'), 'the page cannot see the key')
    ok(!fs.readFileSync(path.join(dir, 'profile', 'keys')).includes('secret'), 'the key is not on disk as text')
    // The window can be gone before the click counts as finished.
    await Promise.all([settings.waitForEvent('close'), settings.locator('#done').click().catch(() => {})])

    await drop()
    await page.locator('.picture-places .waiting').waitFor({ state: 'attached' })
    await toEnd(page); await page.keyboard.type(' And more.') // writing goes on meanwhile
    ok(!(await text(page)).includes('<'), 'nothing in the text before the upload is done')
    await page.locator('[data-state=done]').waitFor({ timeout: 60_000 })
    const t = await text(page)
    ok(/^First paragraph\.\n\n<a href="https:\/\/files\.example\/images\/red-field_[0-9a-f]{6}\/red-field_[0-9a-f]{6}_full\.jpg"[^>]*><picture\s*>[^]*<\/a>\n\nSecond paragraph\. And more\.$/.test(t), t)
    ok(t.includes('alt=""') && t.includes('image/avif') && t.includes('image/webp'), t)
    const sent = await app.evaluate(() => (globalThis as unknown as { sent: { url: string; type: string; cache: string; size: number }[] }).sent)
    // Every address in the text was uploaded, and nothing else.
    const named = [...new Set(t.match(/https:\/\/files\.example\/[^\s",]+/g))].map(u => u.replace('https://files.example/', '')).sort()
    eq(sent.map(s => new URL(s.url).pathname.replace('/pictures/', '')).sort(), named)
    for (const s of sent) {
      ok(s.url.startsWith('https://s3.eu-central-003.backblazeb2.com/pictures/images/') && s.url.includes('X-Amz-Signature='), s.url)
      eq(s.type, `image/${s.url.match(/\.(\w+)\?/)![1].replace('jpg', 'jpeg')}`)
      ok(s.cache.includes('immutable') && s.size > 100, JSON.stringify(s))
    }
    await page.getByRole('button', { name: 'Let Claude write it' }).click()
    await until(async () => (await text(page)).includes('alt="A &quot;red&quot; field"'), 'alt text')
    await page.locator('#picture-list input').fill('A field')
    await page.locator('#pictures-done').click()
    ok((await text(page)).includes('alt="A field"'), 'typed alt text')
    eq(await page.locator('.picture-places > *').count(), 0, 'marks')
  }),
])
