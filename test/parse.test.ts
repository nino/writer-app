import { expect, test } from 'vitest'
import { Text } from '@codemirror/state'
import { parser, plainParser, DocInput, topBlocks } from '../src/markdown.ts'
import { documents } from './documents.ts'

const PIECES = ['word ', 'two words, ', 'end. ', 'É’s ', '*', '**', '_', '`', '[', '](x)', '  \n', '\n', '\\\n', 'www.example.com ', 'http://a.b ', 'me@example.com ', 'mailto:me@example.com ', 'www. ', '<b>', '</b>', '&amp; ', '~~', '!', '1 ', '\n\n', '[^a]', '[^a]: ', '    ', '> ', '- ', '# ', '| a |\n', 'a_b ']

test('passing over words at once gives the same tree', () => {
  let r = 1
  const random = (n: number) => { r = (r * 1664525 + 1013904223) >>> 0; return Math.floor((r / 2 ** 32) * n) }
  for (let i = 0; i < 4000; i++) {
    const s = Array.from({ length: 1 + random(25) }, () => PIECES[random(PIECES.length)]).join('')
    const a = parser.parse(s).toString(), b = plainParser.parse(s).toString()
    if (a !== b) expect({ s, tree: a }).toEqual({ s, tree: b })
    const spans = (p: typeof parser) => { const out: string[] = []; p.parse(s).iterate({ enter: n => { out.push(`${n.name} ${n.from} ${n.to}`) } }); return out }
    expect(spans(parser)).toEqual(spans(plainParser))
  }
})

test('the document reads the same without being joined into one string', () => {
  const s = documents.formatted().slice(0, 30_000)
  const doc = Text.of(s.split('\n'))
  expect(parser.parse(new DocInput(doc, [])).toString()).toBe(parser.parse(s).toString())
  const masked = { from: s.indexOf('```js'), to: s.indexOf('```js') + 60 }
  const blank = s.slice(0, masked.from) + s.slice(masked.from, masked.to).replace(/[^\n]/g, ' ') + s.slice(masked.to)
  expect(parser.parse(new DocInput(doc, [masked])).toString()).toBe(parser.parse(blank).toString())
  expect(topBlocks(parser.parse(s)).length).toBeGreaterThan(50)
})

test('footnotes', () => {
  const read = (s: string) => { const out: string[] = []; parser.parse(s).iterate({ enter: n => { if (/^(Foot|Para)/.test(n.name)) out.push(`${n.name} ${s.slice(n.from, n.to)}`) } }); return out }
  expect(read('Text.[^a] More.\n\n[^a]: One\ntwo.\n\n    Three.\n\nFour.')).toEqual([
    'Paragraph Text.[^a] More.', 'FootnoteReference [^a]',
    'FootnoteDefinition [^a]: One\ntwo.\n\n    Three.', 'FootnoteLabel [^a]:', 'Paragraph One\ntwo.', 'Paragraph Three.', 'Paragraph Four.',
  ])
  expect(read('A\n[^a]: B\n[^b]: C\n# D')).toEqual(['Paragraph A', 'FootnoteDefinition [^a]: B', 'FootnoteLabel [^a]:', 'Paragraph B', 'FootnoteDefinition [^b]: C', 'FootnoteLabel [^b]:', 'Paragraph C'])
  expect(read('`[^a]` \\[^a] [^a b]')).toEqual(['Paragraph `[^a]` \\[^a] [^a b]'])
})
