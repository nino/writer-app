import { describe, expect, it } from 'vitest'
import { parser, topBlocks } from '../src/markdown'
import { definitions, plainen, smarten } from '../src/quotes'

function convert(text: string, how: typeof smarten) {
  let out = '', at = 0
  const blocks = topBlocks(parser.parse(text)), read = (b: typeof blocks[number]) => text.slice(b.from, b.from + b.tree.length)
  const defined = new Set(blocks.flatMap(b => definitions(b, read(b))))
  for (const b of blocks) {
    for (const e of how(b, read(b), defined)) {
      out += text.slice(at, b.from + e.from) + e.insert
      at = b.from + e.to
    }
  }
  return out + text.slice(at)
}
const smart = (s: string) => convert(s, smarten), plain = (s: string) => convert(s, plainen)

describe('typographic quotes, dashes and ellipses', () => {
  it.each([
    [`"Hello," she said. "It's 'fine'."`, '“Hello,” she said. “It’s ‘fine’.”'],
    [`"'Quoted' first," and "last 'quoted'"`, '“‘Quoted’ first,” and “last ‘quoted’”'],
    [`the '90s, rock 'n' roll, 'tis, the dogs' bowls`, 'the ’90s, rock ’n’ roll, ’tis, the dogs’ bowls'],
    ['1--2, and---then -- so', '1–2, and—then – so'],
    ['yes---"no"---yes ("maybe")', 'yes—“no”—yes (“maybe”)'],
    ['*"Hi"* **"there"** "*you*"', '*“Hi”* **“there”** “*you*”'],
    ['# "A" title\n\n- "one"\n- \'two\'\n\n> "three"', '# “A” title\n\n- “one”\n- ‘two’\n\n> “three”'],
    ['"Well..." he said. "...and [...] so...."', '“Well…” he said. “…and […] so….”'],
    ['A line\n"next"', 'A line\n“next”'],
    ['["x"](http://a.b/--c "title") "y"', '[“x”](http://a.b/--c "title") “y”'],
  ])('%s', (from, to) => {
    expect(smart(from)).toBe(to)
    expect(plain(to)).toBe(from)
  })
  it.each([
    '`"a" -- b`', '```\n"a" -- b\n```', '    "a" -- b', 'one\n\n---\n\ntwo', 'Title\n--', 'a | b\n--|--\nc | d',
    '`a...`', '\\...', 'a..b', '<!-- a... -->', '[a](http://b.c/d...e)', 'http://a.b/c... d', 'www.a.b/c... d',
    '[It\'s...] ![b...][]\n\n> [it\'s...]: http://c.d\n\n[b...]: e.png',
    '<!-- "a" -- b -->', '<a title="x--y">z</a>', '<p class="a">\n<code>"b" -- c</code>\n</p>', '\\"a\\"', '[a]: http://b.c "d--e"', '-----', '->, -->',
    '<style>\na::before { content: "--" }\n</style>',
  ])('leaves alone: %s', s => { expect(smart(s)).toBe(s) })
  it('converts text in HTML, and text after code that shows a tag', () => {
    expect(smart('<p class="a">"b" -- c</p>')).toBe('<p class="a">“b” – c</p>')
    expect(smart('Use `<pre>` for "this"')).toBe('Use `<pre>` for “this”')
  })
  it('keeps dashes that would turn into a rule or a heading', () => {
    for (const s of ['one\n\n—', 'one\n–']) expect(plain(s)).toBe(s)
    expect(plain('`“a”` “b”')).toBe('`“a”` "b"')
  })
  it('uses the text around it', () => { expect(smart('“a "b" c”')).toBe('“a “b” c”') })
})
