import { expect, test } from 'vitest'
import { Text } from '@codemirror/state'
import { readWiki, suggest, Vault } from '../src/wiki.ts'
import { countWords, parser, readInline, readStructure, section, topBlocks } from '../src/markdown.ts'
import { smarten } from '../src/quotes.ts'

const FILES = ['Katherine Read.md', 'journals/2014-1.md', 'journals/deep/notes.md', 'other/notes.md', 'other/x/long.md', 'long.md', 'attachments/CleanShot 2026-12-25 at 16.31.01@2x.png', 'a/pic.png', 'b/c/pic.png', 'Cafe\u0301.md', 'v1.2.md']
const vault = new Vault('file:///v/', FILES, 'journals/2026-12-25.md')

test('reads links', () => {
  expect(readWiki('[[Katherine Read|Katherine]] and')).toEqual({ embed: false, target: 'Katherine Read', sub: '', alias: 'Katherine', shown: 17 })
  expect(readWiki('![[a/b.png\\|300]]')).toMatchObject({ embed: true, target: 'a/b.png', alias: '300' })
  expect(readWiki('[[a#One#Two]]')).toMatchObject({ target: 'a', sub: 'Two', shown: 2 })
  expect(readWiki('[[#^id]]')).toMatchObject({ target: '', sub: '^id' })
  for (const s of ['[[]]', '[[ ]]', '[[|a]]', '[[a]', '[[a\nb]]', '[[1]](https://example.com)', '[a]']) expect(readWiki(s)).toBe(null)
})

test('finds files as Obsidian does', () => {
  const to = (s: string, from?: string) => vault.resolve(s, from)
  expect(to('katherine read')).toBe('Katherine Read.md')
  expect(to('CleanShot 2026-12-25 at 16.31.01@2x.png')).toBe('attachments/CleanShot 2026-12-25 at 16.31.01@2x.png')
  expect(to('2014-1')).toBe('journals/2014-1.md')
  expect(to('Caf\u00e9')).toBe('Cafe\u0301.md')
  expect(to('v1.2')).toBe('v1.2.md')
  // Several with one name: next to or below the document first, and one at the top is meant by its bare name.
  expect(to('notes')).toBe('journals/deep/notes.md')
  expect(to('notes', 'other/x/long.md')).toBe('other/notes.md')
  expect(to('other/notes')).toBe('other/notes.md')
  expect(to('long')).toBe('long.md')
  expect(to('pic.png')).toBe('a/pic.png')
  expect(to('c/pic.png')).toBe('b/c/pic.png')
  expect(to('./2014-1')).toBe('journals/2014-1.md')
  expect(to('../long')).toBe('long.md')
  expect(to('../../long')).toBe(undefined)
  expect(to('/notes')).toBe(undefined)
  expect(to('nowhere')).toBe(undefined)
  expect(vault.linkTo('journals/2014-1.md')).toBe('2014-1')
  expect(vault.linkTo('other/notes.md')).toBe('other/notes')
  expect(vault.linkTo('a/pic.png')).toBe('a/pic.png')
  for (const f of FILES) expect(vault.resolve(vault.linkTo(f))).toBe(f)
  expect(vault.url('a/50% #1?.png')).toBe('file:///v/a/50%25%20%231%3F.png')
})

test('suggests files', () => {
  expect(suggest(vault, 'read')).toEqual(['Katherine Read.md'])
  expect(suggest(vault, 'cafe')).toEqual(['Cafe\u0301.md'])
  expect(suggest(vault, 'kr')).toEqual(['Katherine Read.md'])
  expect(suggest(vault, 'other no')).toEqual(['other/notes.md'])
  expect(suggest(vault, 'pic')).toHaveLength(2)
  expect(suggest(vault, '')).toHaveLength(FILES.length)
})

const structure = (s: string) => { const doc = Text.of(s.split('\n')); return readStructure(topBlocks(parser.parse(s)), doc).boxes.map(b => [b.type, s.slice(b.from, b.to)]) }
test('embeds are boxes where they are alone on a line', () => {
  expect(structure('a ![[x]]\n\n![[p@2x.png]]\n\ntext\n![[n]]\nmore\n\n- ![[no]]\n\n`![[no]]`')).toEqual([['image', '![[p@2x.png]]'], ['embed', '![[n]]']])
})

test('links in text', () => {
  const s = 'With [[Katherine Read|K]] and [[it\'s]] in `[[code]]`'
  const { marks, hides } = readInline(parser.parse(s), (a, b) => s.slice(a, b), 0, s.length)
  expect(marks.filter(m => m.wiki).map(m => m.wiki)).toEqual(['[[Katherine Read|K]]', '[[it\'s]]'])
  expect(hides.slice(0, 2).map(h => s.slice(h.from, h.to))).toEqual(['[[Katherine Read|', ']]'])
  expect(countWords('With [[Katherine Read|K]] and [[one two]] ![[x y]]')).toBe(5)
  // The name of a file must stay as it is.
  const [b] = topBlocks(parser.parse(s))
  expect(smarten(b, s)).toEqual([])
})

test('parts of a note', () => {
  const s = '# A\n\none\n\n## B: *b*\n\ntwo ^id\n\n| a |\n|---|\n\n^tab\n\n# C\n\nthree'
  const doc = Text.of(s.split('\n')), blocks = topBlocks(parser.parse(s))
  const part = (sub: string) => { const p = section(doc, blocks, sub); return p && s.slice(p.from, p.to).trim() }
  expect(part('B b')).toBe('## B: *b*\n\ntwo ^id\n\n| a |\n|---|\n\n^tab')
  expect(part('a')!.endsWith('^tab')).toBe(true)
  expect(part('c')).toBe('# C\n\nthree')
  expect(part('^id')).toBe('two ^id')
  expect(part('^tab')).toBe('| a |\n|---|')
  expect(part('none')).toBe(null)
})
