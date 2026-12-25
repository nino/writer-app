// Screenshots of the main states, into test/shots. Needs `pnpm dev --port 5199`.
import type { BrowserContextOptions, PageScreenshotOptions } from 'playwright'
import { launch } from './browser.ts'
const b = await launch()
const shot = async (name: string, opts: BrowserContextOptions, find?: string, clip?: PageScreenshotOptions['clip']) => {
  const p = await b.newPage({ viewport: { width: 1100, height: 800 }, ...opts })
  await p.goto('http://localhost:5199/'); await p.waitForFunction(() => window.foolscap)
  if (find) await p.evaluate(s => { const v = foolscap.view; v.focus(); const a = v.state.doc.toString().indexOf(s); v.dispatch({ selection: { anchor: a + 1 }, effects: (v.constructor as typeof import('@codemirror/view').EditorView).scrollIntoView(a, { y: 'center' }) }) }, find)
  if (name === 'setup') await p.click('#setup')
  await p.waitForTimeout(400)
  await p.screenshot({ path: `test/shots/${name}.png`, clip }); await p.close()
}
await Promise.all([
  shot('link', {}, 'CodeMirror]('), shot('html', {}, '<strong>A note'), shot('dark', { colorScheme: 'dark' }, 'runs on for a while'),
  shot('gap', {}, '\\newpage\n'), shot('setup', { viewport: { width: 420, height: 800 } }),
])
await b.close()
