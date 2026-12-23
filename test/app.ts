// Drives the built desktop app. Usage: pnpm e2e:app  (on Linux without a display: xvfb-run -a pnpm e2e:app)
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
  unfinished.add(name)
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'foolscap-'))
  const file = path.join(dir, 'note.md')
  const apps: ElectronApplication[] = []
  const launch: Tools['launch'] = async (...args) => {
    const app = await _electron.launch({ executablePath, args: ['.', '--no-sandbox', ...args], env: { ...process.env as Record<string, string>, FOOLSCAP_PROFILE: path.join(dir, 'profile') } })
    apps.push(app)
    const page = await app.firstWindow()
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
    await app.evaluate(({ app }) => app.quit())
    await new Promise(r => setTimeout(r, 400))
    eq(app.windows().length, 1, 'cancel keeps the window')
    await answer(app, 'showMessageBox', { response: 0 })
    await answer(app, 'showSaveDialog', { canceled: false, filePath: file })
    const gone = app.waitForEvent('close')
    await app.evaluate(({ app }) => app.quit()).catch(() => {})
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
    await page.getByRole('button', { name: 'Enter them' }).click()
    const field = page.locator('#keys'), says = page.locator('#key-status')
    await field.fill('export B2_APPLICATION_KEY_ID=id\nB2_APPLICATION_KEY="wrong"\nBUCKET_NAME=pictures\nBUCKET_URL=https://files.example')
    await page.locator('#store-keys').click()
    await until(async () => (await says.innerText()).includes('didn’t accept'), 'a wrong key is reported')
    await field.fill('B2_APPLICATION_KEY=secret\nANTHROPIC_API_KEY=sk-test')
    await page.locator('#store-keys').click()
    await until(async () => (await says.innerText()).includes('bucket pictures'), 'keys stored')
    eq(await field.inputValue(), '')
    ok(!JSON.stringify(await page.evaluate(() => [desktop!.keys(), { ...localStorage }])).includes('secret'), 'the page cannot see the key')
    ok(!fs.readFileSync(path.join(dir, 'profile', 'keys')).includes('secret'), 'the key is not on disk as text')
    await page.locator('#done').click()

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
