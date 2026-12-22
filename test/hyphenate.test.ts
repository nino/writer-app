import { expect, test } from 'vitest'
import { hyphenPoints } from '../src/hyphenate'

const show = (w: string, lang = 'en-gb') => {
  const p = hyphenPoints(w, lang)
  return [...w].map((c, i) => (p.includes(i) ? '-' : '') + c).join('')
}
test('splits words with punctuation around them', () => {
  expect(show('hyphenation')).toBe('hy-phen-a-tion')
  expect(show('(“hyphenation’s”),')).toBe('(“hy-phen-a-tion’s”),')
  expect(show('typography', 'en-us')).toBe('ty-pog-ra-phy')
  expect(show('Donaudampfschiff', 'de')).toBe('Do-nau-dampf-schiff')
})
test('leaves the rest alone', () => {
  for (const w of ['only', 'UNESCO', 'https://example.com/hyphenation', 'hyphenation2', 'some_identifier', 'мысленно']) expect(show(w)).toBe(w)
  expect(show('hyphenation', 'none')).toBe('hyphenation')
})
