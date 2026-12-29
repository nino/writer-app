/** Typographic quotes, dashes and ellipses: “ ” ‘ ’, -- for –, --- for —, ... for …. Finds what to change in
 * either direction, leaving code, addresses, HTML tags and front matter alone. No DOM. */
import type { Block } from './markdown'

/** Parts whose text stays as it is. */
const VERBATIM = /^(FencedCode|CodeBlock|InlineCode|HTMLTag|Comment|CommentBlock|ProcessingInstruction|ProcessingInstructionBlock|URL|Autolink|LinkReference|LinkTitle|LinkLabel|HorizontalRule|TableDelimiter|FootnoteReference|FootnoteLabel|WikiLink|WikiEmbed|Escape|Entity)$/
/** Control characters, which quotes have to look past to see what they stand next to. */
const MARKS = /^(EmphasisMark|StrikethroughMark|LinkMark|HeaderMark|QuoteMark|ListMark|TaskMarker)$/
const TAG = /<!--[\s\S]*?(?:-->|$)|<(script|style|pre|code|kbd|samp|textarea)\b(?:"[^"]*"|'[^']*'|[^'">])*>[\s\S]*?(?:<\/\1\s*>|$)|<\/?[a-z](?:"[^"]*"|'[^']*'|[^'">])*>/gi
/** Lines of nothing but marks are rules or table borders, or underline a heading. */
export const ONLY_MARKS = /^[\s>|:=–—-]*$/

const normal = (label: string) => label.slice(1, -1).trim().replace(/\s+/g, ' ').toLowerCase()
/** The labels that a block defines, as in `[label]: address`. */
export function definitions(block: Block, text: string): string[] {
  const out: string[] = []
  block.tree.iterate({ enter({ name, node }) {
    const label = name === 'LinkReference' && node.getChild('LinkLabel')
    if (label) out.push(normal(text.slice(label.from, label.to)))
  } })
  return out
}

/** For each character of a block: 0 text, 1 to be skipped as if it were not there, 2 to be skipped like a word. */
function readMask(block: Block, text: string, defined?: ReadonlySet<string>): Uint8Array {
  const mask = new Uint8Array(text.length)
  block.tree.iterate({
    enter({ name, from, to, node }) {
      // The text of `[label]` or `[label][]` is what finds its definition.
      if (defined?.size && (name === 'Link' || name === 'Image') && !node.getChild('URL')) {
        const label = node.getChild('LinkLabel'), end = label ? label.from : to
        if ((!label || label.to - label.from === 2) && defined.has(normal(text.slice(name === 'Image' ? from + 1 : from, end)))) { mask.fill(2, from, to); return false }
      }
      // Dots after a bare address are not part of it, but “…” would be.
      if (name === 'URL') while (text[to] === '.') to++
      if (MARKS.test(name)) mask.fill(1, from, to)
      else if (VERBATIM.test(name)) { mask.fill(/^(HTMLTag|Comment|URL|LinkTitle|LinkLabel|TableDelimiter|Footnote)/.test(name) ? 1 : 2, from, to); return false }
    },
  })
  // The parser does not look inside HTML blocks, nor at what is between two tags.
  TAG.lastIndex = 0
  for (let m; (m = TAG.exec(text));) {
    if (mask[m.index] === 2) TAG.lastIndex = m.index + 1 // a tag in a piece of code
    else mask.fill(m[1] ? 2 : 1, m.index, TAG.lastIndex)
  }
  return mask
}

const OPENS = /[\s([{“‘«¡¿]/
const DASH = /[-–—/=]/
/** Words that start with an apostrophe, and decades. */
const CUT = /^(?:\d\ds?\b|(?:tis|twas|twere|til|em|cause|bout|round|n)\b)/i

/** Which way a quotation mark turns, given what is on both sides of it. While
 * typing, what follows is unknown. `open` says whether a double quotation is open. */
export function turn(quote: string, prev: string, next: string, open: boolean, typing: boolean): string {
  const [left, right] = quote === '"' ? '“”' : '‘’'
  if (prev === left) return right
  if (quote === "'" && CUT.test(next)) return right
  if (!prev || OPENS.test(prev)) return typing || (next && !/^\s/.test(next)) ? left : right
  if (DASH.test(prev)) return (typing ? quote === "'" || !open : /^[\p{L}\p{N}“‘"'(]/u.test(next)) ? left : right
  return right
}

export interface Edit { from: number; to: number; insert: string }

/** The changes that make one block typographic. Offsets are relative to the block.
 * `defined` has the labels defined anywhere in the document. */
export function smarten(block: Block, text: string, defined?: ReadonlySet<string>): Edit[] {
  if (!/["']|--|\.{3}/.test(text)) return []
  const mask = readMask(block, text, defined), out: Edit[] = []
  let prev = '', open = false, lineStart = 0
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (c === '\n') { lineStart = i + 1; if (text[i + 1] === '\n') open = false }
    if (mask[i]) { if (mask[i] === 2) prev = 'x'; continue }
    if (c === '-' && text[i + 1] === '-') {
      let n = 2
      while (text[i + n] === '-') n++
      const end = text.indexOf('\n', i)
      if (n < 4 && text[i + n] !== '>' && !ONLY_MARKS.test(text.slice(lineStart, end < 0 ? undefined : end))) {
        prev = n === 2 ? '–' : '—'
        out.push({ from: i, to: i + n, insert: prev })
      } else prev = '-'
      i += n - 1
      continue
    }
    if (c === '.' && text.startsWith('...', i) && !mask[i + 1] && !mask[i + 2]) {
      prev = '…'
      out.push({ from: i, to: i + 3, insert: prev })
      i += 2
      continue
    }
    if (c === '"' || c === "'") {
      let j = i + 1
      while (mask[j] === 1) j++
      const next = j >= text.length ? '' : mask[j] ? 'x' : text.slice(j, j + 8)
      prev = turn(c, prev, next, open, false)
      if (c === '"') open = prev === '“'
      out.push({ from: i, to: i + 1, insert: prev })
      continue
    }
    if (c === '“') open = true
    if (c === '”') open = false
    prev = c
  }
  return out
}

const PLAIN: Record<string, string> = { '“': '"', '”': '"', '„': '"', '‟': '"', '‘': "'", '’': "'", '‚': "'", '‛': "'", '–': '--', '—': '---', '…': '...' }
export function plainen(block: Block, text: string, defined?: ReadonlySet<string>): Edit[] {
  if (!/[“”„‟‘’‚‛–—…]/.test(text)) return []
  const mask = readMask(block, text, defined), out: Edit[] = []
  for (const m of text.matchAll(/[“”„‟‘’‚‛–—…]/g)) {
    if (mask[m.index]) continue
    if (/[–—]/.test(m[0])) {
      // Alone on a line, the hyphens would become a rule or turn the line above into a heading.
      const end = text.indexOf('\n', m.index)
      if (ONLY_MARKS.test(text.slice(text.lastIndexOf('\n', m.index) + 1, end < 0 ? undefined : end))) continue
    }
    out.push({ from: m.index, to: m.index + 1, insert: PLAIN[m[0]] })
  }
  return out
}
