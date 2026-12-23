/** Rendering of the constructs that are shown as a single object on the page:
 * HTML, tables and standalone images. */
import DOMPurify from 'dompurify'
import type { SyntaxNode } from '@lezer/common'
import type { Metrics } from './settings'
import { parser, readInline, type BoxType } from './markdown'
import { renderInline } from './render'
import { frontMatterHTML } from './frontmatter'
import { isNote, type Unit } from './units'
import { hyphenPoints } from './hyphenate'
import { noteHTML } from './footnotes'

/** Elements are put together in here, because pictures in the page itself start loading as soon as they exist. */
const scrap = document.implementation.createHTMLDocument()

type Size = { w: number; h: number } | 'loading' | 'failed'
interface Rendered { html: string; h: number }

const images = new Map<string, Size>()
/** Which boxes wait for an image, by its address. */
const waiting = new Map<string, Set<string>>()
const cache = new Map<string, Rendered>()
/** Forgets boxes that are at least this tall. */
export const clearBoxes = (h: number) => { for (const [k, b] of cache) if (b.h >= h) cache.delete(k) }

let onStale = (_keys: Set<string>) => {}
/** Calls back when boxes have to be rendered again because their images arrived. */
export const whenStale = (f: typeof onStale) => { onStale = f }
let stale = new Set<string>()
function markStale(keys: Iterable<string>) {
  if (!stale.size) {
    // Many images arrive at about the same time, so deal with them together.
    setTimeout(() => { const s = stale; stale = new Set(); onStale(s) }, 50)
  }
  for (const k of keys) { cache.delete(k); stale.add(k) }
}

let base: string | undefined
/** Relative image addresses are looked up next to the document, where its location is known. */
export const setImageBase = (b?: string) => {
  if (b === base) return
  base = b
  if (cache.size) markStale([...cache.keys()])
}
const locate = (src: string) => {
  if (!base || /^[a-z][a-z\d+.-]*:|^\/\//i.test(src)) return src
  try { return new URL(src, base).href } catch { return src }
}

function imageSize(src: string, key: string): Size {
  const known = images.get(src)
  if (known === 'loading') waiting.get(src)!.add(key)
  if (known) return known
  images.set(src, 'loading')
  waiting.set(src, new Set([key]))
  const done = (size: Size) => {
    images.set(src, size)
    markStale(waiting.get(src)!)
    waiting.delete(src)
  }
  const img = new Image()
  img.onload = () => done({ w: img.naturalWidth || 300, h: img.naturalHeight || 150 })
  img.onerror = () => done('failed')
  img.src = src
  return 'loading'
}

let sheet: HTMLElement
export const setBoxSheet = (el: HTMLElement) => { sheet = el }

export const boxKey = (u: Unit) => `${u.box!.type}|${u.text}`
export const renderedBox = (u: Unit) => cache.get(boxKey(u))

/** Renders and measures boxes, in one browser layout. */
export function renderBoxes(units: readonly Unit[], m: Metrics) {
  const todo = new Map<string, { html: string; el: HTMLElement }>()
  for (const u of units) {
    const key = boxKey(u)
    if (cache.has(key) || todo.has(key)) continue
    const html = isNote(u) ? noteText(u.text, m) : render(u.box!.type, u.text, key)
    const el = scrap.createElement('div')
    el.className = isNote(u) ? 'note' : 'box-content'
    el.innerHTML = isNote(u) ? noteHTML(html, '') : html
    todo.set(key, { html, el })
  }
  if (!todo.size) return
  sheet.append(...[...todo.values()].map(t => t.el))
  for (const [key, { html, el }] of todo) {
    const h = Math.ceil(el.getBoundingClientRect().height)
    // A footnote can continue on the next page, anything else is cut off.
    cache.set(key, { html, h: el.className === 'note' ? h : html ? Math.min(h, m.contentH) : 0 })
  }
  sheet.replaceChildren()
}

/** The text of a footnote, without its number. */
function noteText(source: string, m: Metrics): string {
  const tree = parser.parse(source), slice = (a: number, b: number) => source.slice(a, b)
  const html = (tree.topNode.firstChild?.getChildren('Paragraph') ?? [])
    .map(p => renderInline(source, readInline(tree, slice, p.from, p.to), p.from, p.to)).join('</p><p>')
  if (!m.justify || m.hyphens === 'none') return html
  // The browser breaks these lines, but has to be told where words can be hyphenated.
  let code = false
  return html.replace(/(<[^>]*>)|[^<\s]+/g, (word, tag) => {
    if (tag) { code = /t-code|t-tag/.test(tag); return tag }
    if (code) return word
    let out = '', at = 0
    for (const p of hyphenPoints(word, m.hyphens)) { out += word.slice(at, p) + '\u00ad'; at = p }
    return out + word.slice(at)
  })
}

function render(type: BoxType, source: string, key: string): string {
  if (type === 'front matter') return frontMatterHTML(source)
  if (type === 'html' && !/^\s*<(?:a|abbr|b|bdi|bdo|br|cite|code|em|i|img|kbd|mark|picture|q|s|samp|small|span|strong|sub|sup|svg|u|var|video|audio|iframe)\b/i.test(source) && /^\s*</.test(source)) return cleanHTML(source, key)
  const tree = parser.parse(source), node = tree.topNode.firstChild
  if (type === 'table' && node?.name === 'Table') return tableHTML(node, source)
  if (node?.name !== 'Paragraph') return cleanHTML(source, key)
  if (type === 'image') return cleanHTML(imageHTML(node, source), key)
  // A paragraph that contains tags: its markdown still counts.
  return cleanHTML(renderInline(source, readInline(tree, (a, b) => source.slice(a, b), node.from, node.to, 0, true), node.from, node.to, true), key)
}

function sizeImages(root: ParentNode, key: string) {
  if (base) for (const el of root.querySelectorAll('[srcset]')) {
    el.setAttribute('srcset', el.getAttribute('srcset')!.replace(/(^|,\s+)([^\s,]\S*)/g, (_, gap, src) => gap + locate(src)))
  }
  for (const img of root.querySelectorAll('img')) {
    const src = locate(img.getAttribute('src') ?? '')
    img.setAttribute('src', src)
    img.setAttribute('loading', 'lazy')
    img.setAttribute('decoding', 'async')
    // With both dimensions given, the space is known before the picture has loaded.
    if (src && /^\d+$/.test(img.getAttribute('width') ?? '') && /^\d+$/.test(img.getAttribute('height') ?? '')) continue
    const size = src ? imageSize(src, key) : 'failed'
    if (typeof size === 'object') {
      if (!img.hasAttribute('width') && !img.hasAttribute('height')) {
        img.setAttribute('width', String(size.w))
        img.setAttribute('height', String(size.h))
      }
    } else {
      const note = scrap.createElement('span')
      note.className = 'no-image'
      note.textContent = size === 'loading' ? 'Loading image…' : `Can’t load image: ${src || 'no address'}`
      img.replaceWith(note)
    }
  }
}

function cleanHTML(source: string, key: string): string {
  const frag: DocumentFragment = DOMPurify.sanitize(source, {
    RETURN_DOM_FRAGMENT: true, USE_PROFILES: { html: true, svg: true },
    FORBID_TAGS: ['style', 'form', 'input', 'button', 'textarea', 'select', 'video', 'audio'],
    FORBID_ATTR: ['id', 'class', 'name', 'autofocus', 'tabindex'],
  })!
  sizeImages(frag, key)
  const el = scrap.createElement('div')
  el.append(frag)
  if (!el.textContent!.trim() && !el.querySelector('img,svg,hr,table')) return ''
  return el.innerHTML
}

function imageHTML(node: SyntaxNode, source: string): string {
  const img = node.firstChild!
  const url = img.getChild('URL')!
  const marks = img.getChildren('LinkMark')
  const i = scrap.createElement('img')
  i.setAttribute('src', source.slice(url.from, url.to).replace(/^<|>$/g, ''))
  i.setAttribute('alt', source.slice(marks[0].to, marks[1].from))
  return i.outerHTML
}

function tableHTML(node: SyntaxNode, source: string): string {
  const slice = (a: number, b: number) => source.slice(a, b)
  const delim = node.getChildren('TableDelimiter').find(d => d.to - d.from > 1)
  const align = delim
    ? slice(delim.from, delim.to).trim().replace(/^\||\|$/g, '').split('|')
      .map(s => /^\s*:.*:\s*$/.test(s) ? 'center' : /:\s*$/.test(s) ? 'right' : 'left')
    : []
  const row = (n: SyntaxNode, tag: string) => {
    // Cells are read from the text between the pipes, because empty ones have no node.
    const cells: string[] = []
    let start = -1
    const pipes = n.getChildren('TableDelimiter')
    const cellNodes = n.getChildren('TableCell')
    const bounds = [n.from, ...pipes.map(p => p.from), n.to]
    for (let i = 0; i < bounds.length - 1; i++) {
      const a = bounds[i], b = bounds[i + 1]
      const cell = cellNodes.find(c => c.from >= a && c.to <= b)
      const edge = (i === 0 && pipes[0]?.from === n.from) || (i === bounds.length - 2 && !cell)
      if (edge || (i === 0 && !cell)) continue
      start++
      const html = cell ? cellHTML(slice(cell.from, cell.to)) : ''
      cells.push(`<${tag} style="text-align:${align[start] ?? 'left'}">${html}</${tag}>`)
    }
    return `<tr>${cells.join('')}</tr>`
  }
  const head = node.getChild('TableHeader')
  return `<table class="md-table"><thead>${head ? row(head, 'th') : ''}</thead><tbody>${node.getChildren('TableRow').map(r => row(r, 'td')).join('')}</tbody></table>`
}

function cellHTML(text: string): string {
  const inline = readInline(parser.parse(text), (a, b) => text.slice(a, b), 0, text.length)
  return renderInline(text, inline, 0, text.length)
}
