/** Finds where words can be hyphenated, with the patterns that TeX uses. */
import gb from 'hyphen/en-gb'
import us from 'hyphen/en-us'
import de from 'hyphen/de'
import es from 'hyphen/es'
import fr from 'hyphen/fr'

export const LANGUAGES: Record<string, { label: string; split: (word: string, options: { hyphenChar: string }) => string }> = {
  'en-gb': { label: 'English (UK)', split: gb.hyphenateSync },
  'en-us': { label: 'English (US)', split: us.hyphenateSync },
  de: { label: 'German', split: de.hyphenateSync },
  es: { label: 'Spanish', split: es.hyphenateSync },
  fr: { label: 'French', split: fr.hyphenateSync },
}

/** One word with punctuation around it, and perhaps an ending like ’s. */
const WORD = /^([^\p{L}\p{N}]*)(\p{L}{5,})(?:['’]\p{L}{1,2})?[^\p{L}\p{N}]*$/u
const known = new Map<string, readonly number[]>()
let language = ''
const NONE: readonly number[] = []

/** Offsets at which a hyphen may be added, at least two letters from the start and three from the end. */
export function hyphenPoints(text: string, lang: string): readonly number[] {
  if (!LANGUAGES[lang] || text.length < 5) return NONE
  if (lang !== language || known.size > 100_000) { known.clear(); language = lang }
  let points = known.get(text)
  if (points) return points
  points = NONE
  const m = WORD.exec(text)
  // Abbreviations stay whole.
  if (m && m[2] !== m[2].toUpperCase()) {
    let at = 0
    const ends = LANGUAGES[lang].split(m[2], { hyphenChar: '\u00ad' }).split('\u00ad').slice(0, -1).map(s => (at += s.length))
    points = ends.filter(p => p >= 2 && p <= m[2].length - 3).map(p => p + m[1].length)
  }
  known.set(text, points)
  return points
}
