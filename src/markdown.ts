/** Reads markdown into two things the rest of the app works with:
 * blocks (one entry per source line, or per HTML block/table/image) and
 * inline marks (what to style, and which control characters to hide). */
import { parser as base, GFM } from '@lezer/markdown'
import type { SyntaxNode, Tree } from '@lezer/common'
import type { Text } from '@codemirror/state'

export const parser = base.configure([GFM])

export type BoxType = 'html' | 'table' | 'image' | 'comment' | 'front matter' | 'page break'

export interface LineCtx {
  kind: 'p' | 'h' | 'code' | 'fence' | 'hr' | 'dim'
  level: number
  quote: number
  list: number
  /** How many list items start on this line. */
  items: number
  /** Paragraph range when it spans several lines, because marks can cross them. */
  para?: { from: number; to: number }
  /** Code block range, so that its fences appear while the cursor is anywhere inside. */
  group?: { from: number; to: number }
}

export interface BoxRange { from: number; to: number; type: BoxType; node?: SyntaxNode }

export interface Structure {
  /** Indexed by line number (1-based). Holes are blank lines. */
  lines: (LineCtx | undefined)[]
  boxes: BoxRange[]
}

const PAGE_BREAK = /^(?:\\(?:newpage|pagebreak)|<!--\s*page-?break\s*-->)\s*$/i

export function frontMatter(text: string): { from: number; to: number } | null {
  const m = /^---[ \t]*\n(?:[^\n]*\n)*?---[ \t]*(?=\n|$)/.exec(text)
  return m && /^[\w-]+\s*:/m.test(m[0]) ? { from: 0, to: m[0].length } : null
}

export function readStructure(tree: Tree, doc: Text): Structure {
  const lines: (LineCtx | undefined)[] = new Array(doc.lines + 1)
  const boxes: BoxRange[] = []

  const fill = (from: number, to: number, c: LineCtx) => {
    const last = doc.lineAt(to).number
    for (let n = doc.lineAt(from).number; n <= last; n++) lines[n] = { ...c, items: lines[n]?.items ?? 0 }
  }

  const walk = (node: SyntaxNode, quote: number, list: number, top: boolean) => {
    for (let c = node.firstChild; c; c = c.nextSibling) {
      const { name, from } = c
      // Some block nodes end on the newline after them.
      const to = c.to > from && doc.sliceString(c.to - 1, c.to) === '\n' ? c.to - 1 : c.to
      const ctx: LineCtx = { kind: 'p', level: 0, quote, list, items: 0 }
      const box = (type: BoxType) => {
        if (top) boxes.push({ from: doc.lineAt(from).from, to: doc.lineAt(to).to, type, node: c! })
        else fill(from, to, { ...ctx, kind: 'dim' })
      }
      if (name === 'Blockquote') {
        fill(from, to, { ...ctx, quote: quote + 1 })
        walk(c, quote + 1, list, false)
      } else if (name === 'BulletList' || name === 'OrderedList') {
        walk(c, quote, list, false)
      } else if (name === 'ListItem') {
        fillItem(from, to, quote, list + 1)
        walk(c, quote, list + 1, false)
      } else if (name === 'Paragraph' || name === 'Task') {
        const text = doc.sliceString(from, to)
        const only = c.firstChild
        if (top && PAGE_BREAK.test(text)) box('page break')
        else if (top && only?.name === 'Image' && only.from === from && only.to === to && only.getChild('URL')) box('image')
        else fill(from, to, { ...ctx, para: text.includes('\n') ? { from, to } : undefined })
      } else if (name.startsWith('ATXHeading')) {
        fill(from, to, { ...ctx, kind: 'h', level: +name.slice(10) })
      } else if (name.startsWith('SetextHeading')) {
        fill(from, to, { ...ctx, kind: 'h', level: +name.slice(13) })
        const under = doc.lineAt(to)
        fill(under.from, under.to, { ...ctx, kind: 'dim' })
      } else if (name === 'FencedCode') {
        const group = { from, to }
        fill(from, to, { ...ctx, kind: 'code', group })
        fill(from, from, { ...ctx, kind: 'fence', group })
        const end = c.lastChild
        if (end?.name === 'CodeMark' && end.from > doc.lineAt(from).to) fill(end.from, end.from, { ...ctx, kind: 'fence', group })
      } else if (name === 'CodeBlock') {
        fill(from, to, { ...ctx, kind: 'code' })
      } else if (name === 'HorizontalRule') {
        fill(from, to, { ...ctx, kind: 'hr' })
      } else if (name === 'Table') {
        box('table')
      } else if (name === 'CommentBlock') {
        box(PAGE_BREAK.test(doc.sliceString(from, to)) ? 'page break' : 'comment')
      } else if (name === 'HTMLBlock' || name === 'ProcessingInstructionBlock') {
        box('html')
      } else if (name === 'LinkReference') {
        fill(from, to, { ...ctx, kind: 'dim' })
      }
    }
  }
  const fillItem = (from: number, to: number, quote: number, list: number) => {
    const first = doc.lineAt(from).number
    const items = (lines[first]?.items ?? 0) + 1
    fill(from, to, { kind: 'p', level: 0, quote, list, items: 0 })
    lines[first]!.items = items
  }
  walk(tree.topNode, 0, 0, true)
  return { lines, boxes }
}

export interface Prefix {
  /** Length of the block markup at the start of the line. */
  length: number
  /** What stands in the hanging area when the raw markup is not shown. */
  bullet: string
  /** Offset of the character inside a task's `[ ]`, or -1. */
  task: number
}

const BULLETS = ['•', '◦', '▪']

export function readPrefix(text: string, c: LineCtx): Prefix {
  let at = 0, quotes = c.quote, items = c.items, bullet = '', task = -1
  if (c.kind === 'h') {
    // The container markup, if any, is taken together with the heading marks.
    const m = /^[\s>]*(?:(?:[-*+]|\d{1,9}[.)])\s+)?#{1,6}(?:\s+|$)/.exec(text)
    return { length: m ? m[0].length : 0, bullet: '', task: -1 }
  }
  for (;;) {
    const rest = text.slice(at)
    let m: RegExpExecArray | null
    if (quotes > 0 && (m = /^\s*>\s?/.exec(rest))) { at += m[0].length; quotes--; continue }
    if (items > 0 && (m = /^\s*([-*+]|\d{1,9}[.)])(?:\s+|$)/.exec(rest))) {
      at += m[0].length
      items--
      bullet = /\d/.test(m[1]) ? m[1] : BULLETS[(c.list - 1) % 3]
      continue
    }
    if (bullet && (m = /^\[([ xX])\](?:\s+|$)/.exec(rest))) {
      task = at + 1
      at += m[0].length
      bullet = m[1] === ' ' ? '☐' : '☑'
    } else if (!bullet && c.list > 0 && c.kind !== 'code' && (m = /^\s+/.exec(rest))) at += m[0].length
    else if (!bullet && c.list > 0 && (m = /^ {1,4}/.exec(rest))) at += m[0].length
    break
  }
  return { length: at, bullet, task }
}

export interface Mark { from: number; to: number; cls: string; href?: string }
/** A range that is hidden unless the cursor touches [near, far]. */
export interface Hide { from: number; to: number; near: number; far: number }
export interface Inline { marks: Mark[]; hides: Hide[] }

const TAGS: Record<string, string> = {
  u: 't-u', ins: 't-u', s: 't-del', del: 't-del', strike: 't-del', b: 't-strong', strong: 't-strong',
  i: 't-em', em: 't-em', cite: 't-em', kbd: 't-kbd', mark: 't-mark', sub: 't-sub', sup: 't-sup',
  small: 't-small', code: 't-code', span: 't-span',
}

/** Inline marks between two positions of the same line. `delta` is subtracted from every position. */
export function readInline(tree: Tree, slice: (from: number, to: number) => string, from: number, to: number, delta = 0): Inline {
  const marks: Mark[] = [], hides: Hide[] = []
  const mark = (a: number, b: number, cls: string, href?: string) => {
    a = Math.max(a, from); b = Math.min(b, to)
    if (a < b) marks.push({ from: a - delta, to: b - delta, cls, href })
  }
  const hide = (a: number, b: number, near: number, far: number) => {
    a = Math.max(a, from); b = Math.min(b, to)
    if (a < b) hides.push({ from: a - delta, to: b - delta, near: near - delta, far: far - delta })
  }
  const open: { tag: string; from: number; to: number }[] = []

  tree.iterate({
    from, to,
    enter(ref) {
      const { name } = ref
      const a = ref.from, b = ref.to
      if (b <= from && a !== b) return false
      switch (name) {
        case 'Emphasis': mark(a, b, 't-em'); break
        case 'StrongEmphasis': mark(a, b, 't-strong'); break
        case 'Strikethrough': mark(a, b, 't-del'); break
        case 'EmphasisMark':
        case 'StrikethroughMark': {
          const p = ref.node.parent!
          hide(a, b, p.from, p.to)
          break
        }
        case 'InlineCode': {
          const n = ref.node
          mark(a, b, 't-code')
          hide(a, n.firstChild!.to, a, b)
          hide(n.lastChild!.from, b, a, b)
          return false
        }
        case 'Link':
        case 'Image': {
          const n = ref.node
          const url = n.getChild('URL'), label = n.getChild('LinkLabel')
          const m = n.getChildren('LinkMark')
          // `[sic]` also parses as a link; without a target it is just text in brackets.
          if ((!url && !label) || m.length < 2) break
          mark(a, b, name === 'Link' ? 't-link' : 't-img', url ? slice(url.from, url.to) : undefined)
          hide(a, m[0].to, a, b)
          hide(m[1].from, b, a, b)
          break
        }
        case 'URL': {
          const p = ref.node.parent!.name
          if (p !== 'Link' && p !== 'Image' && p !== 'LinkReference') mark(a, b, 't-link', slice(a, b))
          break
        }
        case 'LinkMark': {
          const p = ref.node.parent!
          if (p.name === 'Autolink') hide(a, b, p.from, p.to)
          break
        }
        case 'Escape': hide(a, a + 1, a, b); break
        case 'HardBreak': if (slice(a, a + 1) === '\\') hide(a, a + 1, a, a + 1); break
        case 'Comment': hide(a, b, a, b); break
        case 'HeaderMark':
          if (a > from && slice(from, a).trim() && !/^[\s>#]*$/.test(slice(from, a))) hide(a, b, from, to)
          break
        case 'HTMLTag': {
          const m = /^<(\/?)([a-z][\w-]*)[^>]*?(\/?)>$/i.exec(slice(a, b))
          const tag = m?.[2].toLowerCase() ?? ''
          if (!m || m[3] || !TAGS[tag]) { mark(a, b, 't-tag'); break }
          if (!m[1]) { open.push({ tag, from: a, to: b }); break }
          let i = open.length - 1
          while (i >= 0 && open[i].tag !== tag) i--
          if (i < 0) { mark(a, b, 't-tag'); break }
          const o = open[i]
          for (const lost of open.splice(i).slice(1)) mark(lost.from, lost.to, 't-tag')
          mark(o.from, b, TAGS[tag])
          hide(o.from, o.to, o.from, b)
          hide(a, b, o.from, b)
          break
        }
      }
    },
  })
  for (const o of open) mark(o.from, o.to, 't-tag')
  hides.sort((x, y) => x.from - y.from || x.to - y.to)
  return { marks, hides }
}

export const countWords = (s: string) =>
  s.replace(/\]\([^)]*\)|https?:\/\/\S+|<[^>]*>/g, ' ').match(/[\p{L}\p{N}]+(?:['’\-.][\p{L}\p{N}]+)*/gu)?.length ?? 0
