/** Documents that are hard on the layout in different ways. */
const WORDS = 'the of and a to in is was he for it with as his on be at by had not are but from or have an they which one you were her all she there would their we him been has when who will more no if out so said what up its about into than them can only other new some could time these two may then do first any my now such like our over man me even most made after also did many before must through back years where much your way well down should because each just those people how too little state good very make world still own see men work long get here between both life being under never day same another know while last might us great old year off come since against go came right used take three'.split(' ')
/** A small seeded generator, so that every run measures the same text. */
function random(seed: number) {
  return () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32 }
}
const words = (r: () => number, n: number) => Array.from({ length: n }, () => WORDS[Math.floor(r() * WORDS.length)]).join(' ')
const cap = (s: string) => s[0].toUpperCase() + s.slice(1)

function plain(r: () => number) {
  const s = Array.from({ length: 2 + Math.floor(r() * 6) }, () => cap(words(r, 8 + Math.floor(r() * 16))) + '.')
  if (r() < 0.3) s[0] = `*${s[0]}*`
  return s.join(' ')
}
const novel = (n: number, seed = 1) => {
  const r = random(seed)
  let count = 0
  const out: string[] = []
  while (count < n) {
    if (out.length % 40 === 0) out.push(`# Chapter ${out.length / 40 + 1}`)
    const p = plain(r)
    count += p.split(' ').length
    out.push(p)
  }
  return out.join('\n\n')
}
const picture = (i: number) =>
  `data:image/svg+xml;utf8,%3Csvg%20xmlns='http://www.w3.org/2000/svg'%20width='${200 + (i % 7) * 40}'%20height='${90 + (i % 5) * 30}'%3E%3Crect%20width='100%25'%20height='100%25'%20fill='hsl(${(i * 37) % 360},50%25,70%25)'/%3E%3Ctitle%3E${i}%3C/title%3E%3C/svg%3E`

const mixed = (n: number, block: (i: number, r: () => number) => string) => {
  const r = random(7)
  return Array.from({ length: n }, (_, i) => `${plain(r)}\n\n${block(i, r)}`).join('\n\n')
}

/** A picture as a blog's publishing tool writes it: a link around a <picture> with three formats in five sizes. */
export function responsive(i: number, alt = 'Two clamps hold a wooden board in place', height = 600): string {
  const url = `https://files.example/images/img-${4000 + i}/img-${4000 + i}`
  const set = (ext: string) => [480, 800, 1200, 1600, 2400].map(w => `${url}_${w}.${ext} ${w}w`).join(', ')
  const sizes = 'sizes="(max-width: 800px) 100vw, 800px"'
  return `<a href="${url}_full.jpg"><picture>`
    + (i % 2 ? `<source type="image/avif" media="(dynamic-range: high)" ${sizes} srcset="${set('hdr.avif')}">` : '')
    + `<source type="image/avif" ${sizes} srcset="${set('avif')}"><source type="image/webp" ${sizes} srcset="${set('webp')}">`
    + `<img src="${url}_800.jpg" srcset="${set('jpg')}" ${sizes} width="800" height="${height}" alt="${alt}" loading="lazy" decoding="async" style="max-width:100%;height:auto"></picture></a>`
}

export const documents: Record<string, () => string> = {
  short: () => novel(3_000),
  novel: () => novel(100_000),
  huge: () => novel(500_000),
  /** The novel once more, with its pages in rows of two. */
  rows: () => novel(100_000),
  formatted: () => mixed(1500, (i, r) => [
    () => `## Heading *${i}* with \`code\``,
    () => Array.from({ length: 5 }, (_, k) => `${'  '.repeat(k % 3)}- ${words(r, 6)} **${words(r, 2)}** [${words(r, 2)}](https://example.com/${i}/${k})`).join('\n'),
    () => `> ${words(r, 20)} *${words(r, 4)}*\n>\n> - ${words(r, 5)}\n> - ~~${words(r, 3)}~~`,
    () => '```js\n' + Array.from({ length: 8 }, () => `const ${words(r, 1)} = ${JSON.stringify(words(r, 4))}`).join('\n') + '\n```',
    () => Array.from({ length: 12 }, () => `*${words(r, 3)}* **${words(r, 2)}** \`${words(r, 1)}\` H<sub>2</sub>O \\* [${words(r, 1)}](https://example.com/a/long/address)`).join(' '),
  ][i % 5]()),
  footnotes: () => mixed(1500, (i, r) => `${words(r, 40)}[^n${i}] ${words(r, 30)}.[^m${i}]\n\n[^n${i}]: ${words(r, 25)}\n\n[^m${i}]: *${words(r, 6)}*`),
  html: () => mixed(1000, (i, r) => `<div style="padding:12px;background:#eef">\n  <h3>Block ${i}</h3>\n  <p>${words(r, 30)}</p>\n  <ul><li>${words(r, 4)}</li><li>${words(r, 5)}</li></ul>\n</div>`),
  images: () => mixed(500, i => `![Picture ${i}](${picture(i)})`),
  // A long photo post, with markup far longer than its text.
  blog: () => `---\ntitle: "A post"\nstatus: draft\n---\n` + mixed(300, i => i % 3 ? responsive(i) + (i % 3 === 1 ? '\n(16 Aug 2026)' : '') : `<figure>${responsive(i)}<figcaption>(16 Aug 2026)</figcaption></figure>`),
  tables: () => mixed(500, (i, r) => `| A | B | C ${i} |\n|---|:-:|--:|\n` + Array.from({ length: 6 }, () => `| ${words(r, 2)} | *${words(r, 1)}* | ${words(r, 3)} |`).join('\n')),
  // One line of source, as in files where someone never pressed Return.
  'one paragraph': () => { const r = random(3); return Array.from({ length: 1200 }, () => cap(words(r, 12)) + (r() < 0.2 ? ` *${words(r, 3)}*` : '') + '.').join(' ') },
  // Thousands of very short lines.
  lines: () => { const r = random(5); return Array.from({ length: 20_000 }, () => words(r, 4)).join('\n') },
}
export const pasted = () => novel(15_000, 99)
