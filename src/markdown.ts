/** Reads markdown into two things the rest of the app works with:
 * blocks (one entry per source line, or per HTML block/table/image) and
 * inline marks (what to style, and which control characters to hide). */
import { parser as base, GFM, type MarkdownConfig } from '@lezer/markdown'
import type { Input, SyntaxNode, Tree } from '@lezer/common'
import type { Text } from '@codemirror/state'
import { WIKI, headingKey, isImage, readWiki } from './wiki'

/** One or more ordinary words, up to the start of the next one. No inline markup starts inside. */
const PROSE = /(?:[a-zA-Z\u00c0-\u024f’]+[.,;]?[ \n](?![ \n]))+/y

/** Start of a footnote’s text. */
export const NOTE = /^ {0,3}\[\^([^\s[\]]+)\]:/
export const noteLabel = (label: string) => label.toLowerCase()
/** Lines that start something else, even directly after a footnote. */
const STARTS = /^ {0,3}(?:#{1,6}(?:\s|$)|>|```|~~~|[-*+]\s|\d{1,9}[.)]\s|<[a-z!/?]|\||\\(?:newpage|pagebreak)\s*$|([-*_])(?:\s*\1){2,}\s*$|\[\^[^\s[\]]+\]:)/i

/** `[^label]` in the text, and `[^label]: …` at the top level of the document. Further paragraphs of a footnote are indented. */
const Footnotes: MarkdownConfig = {
  defineNodes: ['FootnoteReference', 'FootnoteLabel', { name: 'FootnoteDefinition', block: true }],
  parseInline: [{
    name: 'FootnoteReference', before: 'Link',
    parse(cx, next, pos) {
      if (next !== 91 || cx.char(pos + 1) !== 94) return -1
      const m = /^\[\^[^\s[\]]+\]/.exec(cx.slice(pos, cx.end))
      return m ? cx.addElement(cx.elt('FootnoteReference', pos, pos + m[0].length)) : -1
    },
  }],
  parseBlock: [{
    name: 'FootnoteDefinition',
    endLeaf: (cx, line) => cx.depth === 1 && NOTE.test(line.text),
    parse(cx, line) {
      const m = cx.depth === 1 && NOTE.exec(line.text)
      if (!m) return false
      const from = cx.lineStart + line.text.indexOf('['), body = cx.lineStart + m[0].length
      const parts = [cx.elt('FootnoteLabel', from, body)]
      let start = body, text = line.text.slice(m[0].length), end = cx.lineStart + line.text.length, blank = false
      const paragraph = () => {
        const a = start + text.length - text.trimStart().length, s = text.trim()
        if (s) parts.push(cx.elt('Paragraph', a, a + s.length, cx.parser.parseInline(s, a)))
        text = ''
      }
      while (cx.nextLine()) {
        const t = line.text
        if (!/\S/.test(t)) { paragraph(); blank = true; continue }
        if (blank ? !/^(?: {4}|\t)/.test(t) : STARTS.test(t)) break
        if (text) text += '\n' + t
        else { start = cx.lineStart; text = t }
        end = cx.lineStart + t.length
        blank = false
      }
      paragraph()
      cx.addElement(cx.elt('FootnoteDefinition', from, end, parts))
      return true
    },
  }],
}

/** `[[file]]` and `![[file]]`, as Obsidian writes them. */
const WikiLinks: MarkdownConfig = {
  defineNodes: ['WikiLink', 'WikiEmbed'],
  parseInline: [{
    name: 'WikiLink', before: 'Link',
    parse(cx, next, pos) {
      const embed = next === 33
      if ((!embed && next !== 91) || cx.char(pos + 1) !== 91 || (embed && cx.char(pos + 2) !== 91)) return -1
      const m = WIKI.exec(cx.slice(pos, cx.end))
      return m ? cx.addElement(cx.elt(embed ? 'WikiEmbed' : 'WikiLink', pos, pos + m[0].length)) : -1
    },
  }],
}

/** The parser as it comes, which tries every kind of markup at every character. */
export const plainParser = base.configure([GFM, Footnotes, WikiLinks])
/** The same, but passing over ordinary words at once. */
export const parser = base.configure([GFM, Footnotes, WikiLinks, {
  parseInline: [{
    name: 'Prose', before: 'Escape',
    parse(cx, _next, pos) {
      PROSE.lastIndex = pos - cx.offset
      return PROSE.test(cx.text) ? cx.offset + PROSE.lastIndex : -1
    },
  }],
}])

export type BoxType = 'html' | 'table' | 'image' | 'comment' | 'front matter' | 'page break' | 'footnote' | 'embed'

export interface LineCtx {
  kind: 'p' | 'h' | 'code' | 'fence' | 'hr' | 'dim'
  level: number
  quote: number
  list: number
  /** How many list items start on this line. */
  items: number
  /** Where a paragraph of several lines starts. */
  para: number
  /** Whether an inline mark may cross into this line from a neighbouring one. */
  crossed: boolean
  /** Code block range, so that its fences appear while the cursor is anywhere inside. */
  group?: Span
  /** The syntax tree of the top-level block, and where it starts. */
  tree: Tree
  base: number
}

export interface Span { from: number; to: number }
export interface BoxRange extends Span { type: BoxType }

/** A top-level block of the document. The parser hands back the same `tree`
 * object for as long as a block stays unchanged, which makes edits cheap to find. */
export interface Block { tree: Tree; from: number }

export function topBlocks(tree: Tree): Block[] {
  const out: Block[] = []
  const add = (t: Tree, at: number) => {
    for (let i = 0; i < t.children.length; i++) {
      const c = t.children[i] as Tree, from = at + t.positions[i]
      if (c.type?.isAnonymous && c.children) add(c, from)
      else out.push({ tree: c, from })
    }
  }
  add(tree, 0)
  return out
}

/** Feeds the document to the parser without joining it into one string.
 * Text inside `masked` reads as blank, so the parser does not see it. */
export class DocInput implements Input {
  private cursor
  private at = 0
  private text = ''
  readonly length: number
  readonly lineChunks = true
  constructor(readonly doc: Text, readonly masked: readonly Span[]) {
    this.length = doc.length
    this.cursor = doc.iter()
  }
  private hide(s: string, from: number) {
    for (const m of this.masked) {
      const a = Math.max(m.from - from, 0), b = Math.min(m.to - from, s.length)
      if (a < b) s = s.slice(0, a) + s.slice(a, b).replace(/[^\n]/g, ' ') + s.slice(b)
    }
    return s
  }
  chunk(pos: number) {
    if (pos < this.at) { this.cursor = this.doc.iter(); this.at = 0; this.text = '' }
    this.text = this.cursor.next(pos - this.at).value
    this.at = pos + this.text.length
    return this.hide(this.text, pos)
  }
  read(from: number, to: number) { return this.hide(this.doc.sliceString(from, to), from) }
}

const PAGE_BREAK = /^(?:\\(?:newpage|pagebreak)|<!--\s*page-?break\s*-->)\s*$/i
const MEDIA = /^<(?:img|picture|svg|video|audio|iframe|object|embed|canvas)\b/i

export function frontMatter(doc: Text): Span | null {
  if (!/^---[ \t]*$/.test(doc.line(1).text)) return null
  let keys = false
  for (let n = 2; n <= Math.min(doc.lines, 500); n++) {
    const { text, to } = doc.line(n)
    if (/^---[ \t]*$/.test(text)) return keys ? { from: 0, to } : null
    if (/^[\w-]+\s*:/.test(text)) keys = true
  }
  return null
}

/** Where a heading with everything under it is, or the block with a name such as `^this`. */
export function section(doc: Text, blocks: readonly Block[], sub: string): { from: number; to: number } | null {
  const text = (b: Block) => doc.sliceString(b.from, Math.min(doc.length, b.from + b.tree.length)).trimEnd()
  const whole = (b: Block) => ({ from: doc.lineAt(b.from).from, to: b.from + text(b).length })
  if (sub[0] === '^') {
    const mark = sub.toLowerCase()
    for (let i = 0; i < blocks.length; i++) {
      const t = text(blocks[i]).toLowerCase()
      // Below a table or a list, the name stands on a line of its own.
      if (t === mark && i) return whole(blocks[i - 1])
      if (t.endsWith(' ' + mark) || t.endsWith('\n' + mark)) return whole(blocks[i])
    }
    return null
  }
  const level = (b: Block) => +(/^(?:ATX|Setext)Heading(\d)/.exec(b.tree.type.name)?.[1] ?? 0)
  const title = headingKey(sub)
  const i = blocks.findIndex(b => level(b) && headingKey(text(b).replace(/\n[=-]+$/, '')) === title)
  if (i < 0) return null
  const next = blocks.slice(i + 1).find(b => level(b) && level(b) <= level(blocks[i]))
  return { from: doc.lineAt(blocks[i].from).from, to: next ? doc.lineAt(next.from).from - 1 : doc.length }
}

export interface Structure {
  /** By line number. Missing lines are blank. */
  lines: Map<number, LineCtx>
  boxes: BoxRange[]
}

export function readStructure(blocks: readonly Block[], doc: Text): Structure {
  const lines = new Map<number, LineCtx>()
  const boxes: BoxRange[] = []
  let base = 0
  let tree: Tree

  const fill = (from: number, to: number, c: LineCtx) => {
    const last = doc.lineAt(to).number
    for (let n = doc.lineAt(from).number; n <= last; n++) lines.set(n, { ...c, items: lines.get(n)?.items ?? 0 })
  }

  const read = (c: SyntaxNode, quote: number, list: number, top: boolean) => {
    const { name } = c
    const from = base + c.from
    // Some block nodes end on the newline after them.
    const to = c.to > c.from && doc.sliceString(base + c.to - 1, base + c.to) === '\n' ? base + c.to - 1 : base + c.to
    const ctx: LineCtx = { kind: 'p', level: 0, quote, list, items: 0, para: -1, crossed: false, tree, base }
    const box = (type: BoxType) => {
      if (top) boxes.push({ from: doc.lineAt(from).from, to: doc.lineAt(to).to, type })
      else fill(from, to, { ...ctx, kind: 'dim' })
    }
    const inside = (quote: number, list: number) => { for (let k = c.firstChild; k; k = k.nextSibling) read(k, quote, list, false) }
    if (name === 'Blockquote') {
      fill(from, to, { ...ctx, quote: quote + 1 })
      inside(quote + 1, list)
    } else if (name === 'BulletList' || name === 'OrderedList') {
      inside(quote, list)
    } else if (name === 'ListItem') {
      const first = doc.lineAt(from).number
      const items = (lines.get(first)?.items ?? 0) + 1
      fill(from, to, { ...ctx, list: list + 1 })
      lines.get(first)!.items = items
      inside(quote, list + 1)
    } else if (name === 'Paragraph' || name === 'Task') {
      paragraph(c, from, to, ctx, box, top)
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
      if (end?.name === 'CodeMark' && base + end.from > doc.lineAt(from).to) fill(base + end.from, base + end.from, { ...ctx, kind: 'fence', group })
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
    } else if (name === 'FootnoteDefinition') {
      box('footnote')
    } else if (name === 'LinkReference') {
      fill(from, to, { ...ctx, kind: 'dim' })
    }
  }

  const paragraph = (c: SyntaxNode, from: number, to: number, ctx: LineCtx, box: (t: BoxType) => void, top: boolean) => {
    const only = c.firstChild
    if (top) {
      if (to - from < 40 && PAGE_BREAK.test(doc.sliceString(from, to))) return box('page break')
      if (only?.name === 'Image' && only.from === c.from && base + only.to === to && only.getChild('URL')) return box('image')
      // Markdown calls `<a><picture>…` a paragraph, because more follows the first tag on its line.
      if (only?.name === 'HTMLTag' && only.from === c.from) for (let k: SyntaxNode | null = only; k; k = k.nextSibling) {
        if (k.name === 'HTMLTag' && MEDIA.test(doc.sliceString(base + k.from, base + Math.min(k.to, k.from + 12)))) return box('html')
      }
    }
    // Obsidian shows embedded files between the lines of a paragraph as well.
    let shown = 0
    if (top) for (let k = only; k; k = k.nextSibling) {
      if (k.name !== 'WikiEmbed') continue
      const line = doc.lineAt(base + k.from), source = line.text.trim()
      if (source.length !== k.to - k.from) continue
      boxes.push({ from: line.from, to: line.to, type: isImage(readWiki(source)!.target) ? 'image' : 'embed' })
      shown++
    }
    const first = doc.lineAt(from)
    if (shown && to <= first.to) return
    if (to <= first.to) return fill(from, to, ctx)
    fill(from, to, { ...ctx, para: from })
    for (let k = only; k; k = k.nextSibling) {
      if (k.name === 'HardBreak' || k.name === 'QuoteMark') continue
      const a = doc.lineAt(base + k.from).number, b = doc.lineAt(base + k.to).number
      if (a < b) for (let n = a; n <= b; n++) { const l = lines.get(n); if (l) l.crossed = true }
    }
  }

  for (const b of blocks) {
    base = b.from
    tree = b.tree
    if (tree.topNode) read(tree.topNode, 0, 0, true)
  }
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

export interface Mark { from: number; to: number; cls: string; href?: string; /** For links to files: what is between the brackets. */ wiki?: string }
/** A range that is hidden unless the cursor touches [near, far]. */
export interface Hide { from: number; to: number; near: number; far: number; /** Shown in its place. */ text?: string }
export interface Inline { marks: Mark[]; hides: Hide[]; /** References to footnotes. */ notes?: { from: number; to: number; label: string }[] }

const TAGS: Record<string, string> = {
  u: 't-u', ins: 't-u', s: 't-del', del: 't-del', strike: 't-del', b: 't-strong', strong: 't-strong',
  i: 't-em', em: 't-em', cite: 't-em', kbd: 't-kbd', mark: 't-mark', sub: 't-sub', sup: 't-sup',
  small: 't-small', code: 't-code', span: 't-span',
}

/** Inline marks between two positions of the same line. `delta` is subtracted from every position.
 * With `raw`, every HTML tag is marked as such, instead of being read as a style. */
export function readInline(tree: Tree, slice: (from: number, to: number) => string, from: number, to: number, delta = 0, raw = false): Inline {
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
  const notes: NonNullable<Inline['notes']> = []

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
        case 'WikiLink':
        case 'WikiEmbed': {
          const source = slice(a, b), { shown } = readWiki(source)!
          mark(a, b, 't-wiki')
          if (a >= from && b <= to) marks[marks.length - 1].wiki = source
          hide(a, a + shown, a, b)
          hide(b - 2, b, a, b)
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
        case 'FootnoteReference':
          if (a >= from && b <= to) notes.push({ from: a - delta, to: b - delta, label: noteLabel(slice(a + 2, b - 1)) })
          return false
        case 'Escape': hide(a, a + 1, a, b); break
        case 'HardBreak': if (slice(a, a + 1) === '\\') hide(a, a + 1, a, a + 1); break
        case 'Comment': hide(a, b, a, b); break
        case 'HeaderMark':
          if (a > from && slice(from, a).trim() && !/^[\s>#]*$/.test(slice(from, a))) hide(a, b, from, to)
          break
        case 'HTMLTag': {
          const m = /^<(\/?)([a-z][\w-]*)[^>]*?(\/?)>$/i.exec(slice(a, b))
          const tag = m?.[2].toLowerCase() ?? ''
          if (!m || m[3] || raw || !TAGS[tag]) { mark(a, b, 't-tag'); break }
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
  return notes.length ? { marks, hides, notes } : { marks, hides }
}

export const countWords = (s: string) =>
  s.replace(/!\[\[[^[\]]*\]\]|\[\[[^[\]|]*\||\[\^[^\s[\]]+\]:?|\]\([^)]*\)|https?:\/\/\S+|<[^>]*>/g, ' ').match(/[\p{L}\p{N}]+(?:['’\-.][\p{L}\p{N}]+)*/gu)?.length ?? 0
