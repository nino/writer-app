// Draws the flat versions of the app icon from the layers in icon.icon:
// icon.icns for macOS before 26, icon.png for Linux, Windows and development.
// Usage: pnpm icon
import { readFileSync, writeFileSync } from 'fs'
import path from 'path'
import { chromium } from 'playwright'

const dir = import.meta.dirname
interface Icon { 'fill-specializations': { value: { 'linear-gradient': string[] } }[]; groups: { layers: { 'image-name': string }[]; shadow: { kind: string } }[] }
const icon: Icon = JSON.parse(readFileSync(path.join(dir, 'icon.icon/icon.json'), 'utf8'))
const colour = (s: string) => `rgb(${s.replace('srgb:', '').split(',').slice(0, 3).map(n => Math.round(+n * 255)).join(',')})`
const [top, bottom] = icon['fill-specializations'][0].value['linear-gradient'].map(colour)
const layer = (name: string) => readFileSync(path.join(dir, 'icon.icon/Assets', name), 'utf8').replace(/^<svg[^>]*>|<\/svg>\s*$/g, '')
// The first group in the file is the one in front.
const groups = icon.groups.toReversed().map(g =>
  `<g${g.shadow.kind === 'none' ? '' : ' filter="url(#lift)"'}>${g.layers.toReversed().map(l => layer(l['image-name'])).join('')}</g>`)

/** Apple's rounded square, whose corners curve in gradually. */
function squircle(size: number, r: number): string {
  const corner = [[1.52866, 0], [1.08849, 0, 0.86841, 0, 0.63149, 0.07491], [0.37282, 0.16906, 0.16906, 0.37282, 0.07491, 0.63149], [0, 0.86841, 0, 1.08849, 0, 1.52866]]
  // Each corner is the first one, turned by a quarter about the centre.
  const turned = (k: number) => corner.map(c => {
    const out: string[] = []
    for (let i = 0; i < c.length; i += 2) {
      let x = size - c[i] * r, y = c[i + 1] * r
      for (let j = 0; j < k; j++) [x, y] = [size - y, x]
      out.push(`${x.toFixed(2)} ${y.toFixed(2)}`)
    }
    return out.join(' ')
  })
  return [0, 1, 2, 3].map(k => { const [a, ...b] = turned(k); return `${k ? 'L' : 'M'}${a}` + b.map(c => `C${c}`).join('') }).join('') + 'Z'
}

// macOS icons before 26 leave a margin of 100 around a shape of 824.
const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024">
  <defs>
    <linearGradient id="fill" x2="0" y2="1"><stop stop-color="${top}"/><stop offset="1" stop-color="${bottom}"/></linearGradient>
    <linearGradient id="rim" x2="0" y2="1"><stop stop-color="#fff" stop-opacity=".4"/><stop offset=".4" stop-color="#fff" stop-opacity=".08"/><stop offset="1" stop-color="#fff" stop-opacity=".1"/></linearGradient>
    <clipPath id="shape"><path d="${squircle(824, 185.4)}"/></clipPath>
    <filter id="drop" x="-20%" y="-20%" width="140%" height="140%"><feDropShadow dy="10" stdDeviation="10" flood-opacity=".3"/></filter>
    <filter id="lift" x="-20%" y="-20%" width="140%" height="140%"><feDropShadow dy="12" stdDeviation="14" flood-color="#06303a" flood-opacity=".35"/></filter>
  </defs>
  <g transform="translate(100 100)">
    <path d="${squircle(824, 185.4)}" fill="url(#fill)" filter="url(#drop)"/>
    <g clip-path="url(#shape)">
      <g transform="scale(${824 / 1024})">${groups.join('')}</g>
      <path d="${squircle(824, 185.4)}" fill="none" stroke="url(#rim)" stroke-width="4"/>
    </g>
  </g>
</svg>`

const browser = await chromium.launch()
const png = async (size: number) => {
  const page = await browser.newPage({ viewport: { width: size, height: size } })
  await page.setContent(`<style>body{margin:0}svg{display:block;width:100vw;height:100vh}</style>${svg}`)
  const out = await page.screenshot({ omitBackground: true })
  await page.close()
  return out
}
const parts = await Promise.all(([['icp4', 16], ['ic11', 32], ['icp5', 32], ['ic12', 64], ['ic07', 128], ['ic13', 256], ['ic08', 256], ['ic14', 512], ['ic09', 512], ['ic10', 1024]] as const).map(async ([type, size]) => {
  const data = await png(size), head = Buffer.alloc(8)
  head.write(type, 'latin1')
  head.writeUInt32BE(data.length + 8, 4)
  return Buffer.concat([head, data])
}))
const head = Buffer.alloc(8)
head.write('icns', 'latin1')
head.writeUInt32BE(8 + parts.reduce((n, p) => n + p.length, 0), 4)
writeFileSync(path.join(dir, 'icon.icns'), Buffer.concat([head, ...parts]))
writeFileSync(path.join(dir, 'icon.png'), await png(1024))
await browser.close()
