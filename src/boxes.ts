/** Rendering of the constructs that are shown as a single object on the page:
 * HTML blocks, tables, standalone images, comments and page breaks. */
import DOMPurify from 'dompurify'
import type { Text } from '@codemirror/state'
import type { SyntaxNode } from '@lezer/common'
import type { Metrics } from './settings'
import { parser, readInline, type BoxRange } from './markdown'
import { renderInline, escapeHTML } from './render'

type Size = { w: number; h: number } | 'loading' | 'failed'
const images = new Map<string, Size>()
let onImage = () => {}
export const whenImageLoads = (f: () => void) => { onImage = f }

let base: string | undefined
/** Relative image addresses are looked up next to the document, where its location is known. */
export const setImageBase = (b?: string) => { if (b !== base) { base = b; cache.clear() } }
const locate = (src: string) => {
  if (!base || /^[a-z][a-z\d+.-]*:|^\/\//i.test(src)) return src
  try { return new URL(src, base).href } catch { return src }
}

function imageSize(src: string): Size {
  const known = images.get(src)
  if (known) return known
  images.set(src, 'loading')
  const img = new Image()
  img.onload = () => { images.set(src, { w: img.naturalWidth || 300, h: img.naturalHeight || 150 }); done() }
  img.onerror = () => { images.set(src, 'failed'); done() }
  const done = () => { cache.clear(); onImage() }
  img.src = src
  return 'loading'
}

let cache = new Map<string, { html: string; h: number }>()
export const clearBoxes = () => { cache = new Map() }

let sheet: HTMLElement
export const setBoxSheet = (el: HTMLElement) => { sheet = el }

export function renderBox(b: BoxRange, doc: Text, m: Metrics): { html: string; h: number } {
  if (b.type === 'comment' || b.type === 'page break' || b.type === 'front matter') return { html: '', h: 0 }
  const source = doc.sliceString(b.from, b.to)
  const key = b.type + source
  let r = cache.get(key)
  if (!r) {
    const html = b.type === 'html' ? cleanHTML(source)
      : b.type === 'table' ? tableHTML(b.node!, doc)
      : imageHTML(b.node!, doc)
    const el = document.createElement('div')
    el.className = 'box-content'
    el.innerHTML = html
    sheet.append(el)
    const h = Math.min(Math.ceil(el.getBoundingClientRect().height), m.contentH)
    el.remove()
    r = { html, h }
    cache.set(key, r)
  }
  return r
}

function sizeImages(root: ParentNode) {
  for (const img of root.querySelectorAll('img')) {
    const src = locate(img.getAttribute('src') ?? '')
    img.setAttribute('src', src)
    const size = src ? imageSize(src) : 'failed'
    if (typeof size === 'object') {
      if (!img.hasAttribute('width') && !img.hasAttribute('height')) {
        img.setAttribute('width', String(size.w))
        img.setAttribute('height', String(size.h))
      }
    } else {
      const note = document.createElement('span')
      note.className = 'no-image'
      note.textContent = size === 'loading' ? 'Loading image…' : `Can’t load image: ${src || 'no address'}`
      img.replaceWith(note)
    }
  }
}

function cleanHTML(source: string): string {
  const frag: DocumentFragment = DOMPurify.sanitize(source, {
    RETURN_DOM_FRAGMENT: true, USE_PROFILES: { html: true, svg: true },
    FORBID_TAGS: ['style', 'form', 'input', 'button', 'textarea', 'select', 'video', 'audio'],
    FORBID_ATTR: ['id', 'class', 'name', 'autofocus', 'tabindex'],
  })!
  sizeImages(frag)
  const el = document.createElement('div')
  el.append(frag)
  if (!el.textContent!.trim() && !el.querySelector('img,svg,hr,table')) return ''
  return el.innerHTML
}

function imageHTML(node: SyntaxNode, doc: Text): string {
  const img = node.firstChild!
  const url = img.getChild('URL')!
  const marks = img.getChildren('LinkMark')
  const el = document.createElement('div')
  const i = document.createElement('img')
  // Goes through the sanitizer like everything else, since the address comes from the file.
  i.setAttribute('src', doc.sliceString(url.from, url.to).replace(/^<|>$/g, ''))
  i.setAttribute('alt', doc.sliceString(marks[0].to, marks[1].from))
  el.append(i)
  return cleanHTML(el.innerHTML)
}

function tableHTML(node: SyntaxNode, doc: Text): string {
  const slice = (a: number, b: number) => doc.sliceString(a, b)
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
  return text ? renderInline(text, inline, 0, text.length) : escapeHTML(text)
}
