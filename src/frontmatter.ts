/** Shows a document's front matter as its title and a table of everything else. */
import { isMap, isScalar, isSeq, parseDocument } from 'yaml'
import { escapeHTML } from './render'

function valueHTML(v: unknown): string {
  if (isScalar(v)) return escapeHTML(String(v.value ?? '')).replace(/\n(?=.)/g, '<br>')
  if (isSeq(v)) {
    return v.items.every(i => isScalar(i)) ? v.items.map(valueHTML).join(', ') : v.items.map(i => `<div>${valueHTML(i)}</div>`).join('')
  }
  if (isMap(v)) return rows(v.items)
  return ''
}

const rows = (items: { key: unknown; value: unknown }[]) =>
  `<table><tbody>${items.map(p => `<tr><th scope="row">${valueHTML(p.key)}</th><td>${valueHTML(p.value)}</td></tr>`).join('')}</tbody></table>`

export function frontMatterHTML(source: string): string {
  const text = source.replace(/^---[ \t]*\n/, '').replace(/\n?---[ \t]*$/, '')
  // In this schema every value is a string, so dates and numbers show exactly as written.
  const { contents, errors } = parseDocument(text, { schema: 'failsafe', uniqueKeys: false })
  if (errors.length || !isMap(contents)) return `<div class="front"><pre>${escapeHTML(text)}</pre></div>`
  const isTitle = (p: { key: unknown; value: unknown }) => isScalar(p.key) && p.key.value === 'title' && isScalar(p.value) && !!p.value.value
  const title = contents.items.find(isTitle), rest = contents.items.filter(p => p !== title)
  return `<div class="front">${title ? `<div class="front-title">${valueHTML(title.value)}</div>` : ''}${rest.length ? rows(rest) : ''}</div>`
}
