export interface Settings {
  paper: string
  /** Used when paper is 'custom', in millimetres. */
  customW: number
  customH: number
  /** Margins in millimetres. */
  marginX: number
  marginY: number
  font: string
  /** Font size in points. */
  size: number
  /** Line spacing as a multiple of the font size. */
  leading: number
  /** Space between paragraphs, in lines. */
  gap: number
  /** 'gap' separates paragraphs by space, 'indent' by indenting their first line. */
  paragraphs: string
  /** First-line indent, in ems. */
  indent: number
  justify: boolean
  /** Language to hyphenate justified text in, or 'none'. */
  hyphens: string
  /** Typographic quotes and dashes while typing. */
  smart: boolean
  /** Pages next to each other, as many as fit. */
  spread: boolean
  /** 'fit' or a percentage. */
  zoom: string
}

export const PAPERS: Record<string, { label: string; w: number; h: number }> = {
  a4: { label: 'A4', w: 210, h: 297 },
  a5: { label: 'A5', w: 148, h: 210 },
  b5: { label: 'B5', w: 176, h: 250 },
  letter: { label: 'US Letter', w: 215.9, h: 279.4 },
  legal: { label: 'US Legal', w: 215.9, h: 355.6 },
}

export const FONTS: Record<string, { label: string; css: string; x?: number }> = {
  // `x` is how much taller an x is than the font file says.
  // Tinos is a free font with the letter widths of Times New Roman, for where that is not installed.
  times: { label: 'Times New Roman', css: "'Times New Roman', Tinos, serif" },
  serif: { label: 'Source Serif', css: "'Source Serif 4', Georgia, serif", x: 492 / 475 },
  sans: { label: 'Source Sans', css: "'Source Sans 3', Helvetica, sans-serif" },
  courier: { label: 'Courier Prime', css: "'Courier Prime', Courier, monospace" },
}

export const DEFAULTS: Settings = {
  paper: 'a4', customW: 210, customH: 297, marginX: 25, marginY: 25,
  font: 'times', size: 12, leading: 1.5, gap: 0.5, paragraphs: 'indent', indent: 1.5, justify: true, hyphens: 'en-gb', smart: true, spread: false, zoom: 'fit',
}

/** What to store: only the settings that differ, so that the rest follow the defaults if those change. */
export const chosen = (s: Settings): Partial<Settings> =>
  Object.fromEntries(Object.entries(s).filter(([k, v]) => v !== DEFAULTS[k as keyof Settings]))

/** Reads stored settings. Earlier versions stored all of them after any change, including
 * the defaults of the time, which are left out here because nobody chose them. */
export function restore(json: string | null): Settings {
  const saved: Partial<Settings> = JSON.parse(json ?? '{}')
  if (Object.keys(DEFAULTS).every(k => k in saved || k === 'hyphens' || k === 'smart' || k === 'spread')) {
    const old: Partial<Settings> = { font: 'serif', paragraphs: 'gap', justify: false }
    for (const k of Object.keys(old) as (keyof Settings)[]) if (saved[k] === old[k]) delete saved[k]
  }
  return { ...DEFAULTS, ...saved }
}

/** Everything the layout needs, in whole CSS pixels. */
export interface Metrics {
  pageW: number; pageH: number
  mmW: number; mmH: number
  marginX: number; marginY: number
  contentW: number; contentH: number
  font: string
  /** How far the x-height that the browser reports is off. */
  x: number
  fontSize: number
  line: number
  sep: number
  /** First-line indent, 0 when paragraphs are separated by space. */
  firstLine: number
  justify: boolean
  hyphens: string
  /** Width of the hanging area for block markers such as `##`. */
  hang: number
  listIndent: number
  quoteIndent: number
  heads: { size: number; line: number; padTop: number }[]
  /** Footnotes: size and height of their lines, and the space above the first one. */
  note: { size: number; line: number; sep: number }
  /** Vertical space between two sheets on screen. */
  desk: number
}

const PX = 96 / 25.4
const num = (v: unknown, lo: number, hi: number, fallback: number) => {
  const n = Number(v)
  return Number.isFinite(n) && v !== '' ? Math.min(hi, Math.max(lo, n)) : fallback
}

export function computeMetrics(s: Settings): Metrics {
  const paper = PAPERS[s.paper] ?? {
    w: num(s.customW, 70, 600, 210), h: num(s.customH, 70, 900, 297),
  }
  // Rounded down, so that a printed sheet never spills onto a second one.
  const pageW = Math.floor(paper.w * PX), pageH = Math.floor(paper.h * PX)
  const marginX = Math.min(Math.round(num(s.marginX, 0, 100, 25) * PX), Math.floor(pageW * 0.35))
  const marginY = Math.min(Math.round(num(s.marginY, 0, 100, 25) * PX), Math.floor(pageH * 0.35))
  const fontSize = (num(s.size, 6, 36, 12) * 96) / 72
  const line = Math.round(fontSize * num(s.leading, 1, 3, 1.5))
  const em = Math.round(fontSize)
  return {
    pageW, pageH, mmW: paper.w, mmH: paper.h, marginX, marginY,
    contentW: pageW - 2 * marginX, contentH: pageH - 2 * marginY,
    font: (FONTS[s.font] ?? FONTS.times).css, x: (FONTS[s.font] ?? FONTS.times).x ?? 1,
    fontSize, line,
    sep: Math.round(line * num(s.gap, 0, 2, 0.5)),
    firstLine: s.paragraphs === 'indent' ? Math.round(fontSize * num(s.indent, 0, 10, 1.5)) : 0,
    justify: !!s.justify, hyphens: s.hyphens,
    hang: em * 5,
    listIndent: Math.round(em * 1.7),
    quoteIndent: Math.round(em * 1.4),
    heads: [1.9, 1.45, 1.2, 1, 1, 1].map((k, i) => ({
      size: fontSize * k,
      line: Math.round(Math.max(fontSize * k * 1.22, i > 2 ? line : 0)),
      padTop: Math.round(line * [0.5, 0.6, 0.4, 0.2, 0.2, 0.2][i]),
    })),
    note: { size: fontSize * 5 / 6, line: Math.round(line * 5 / 6), sep: Math.round(line * 0.8) },
    desk: 28,
  }
}

/** The stylesheet for typeset text. The editor, the measuring sheet and the
 * printed pages all use it, which is what keeps their line breaks identical. */
export function metricsCSS(m: Metrics): string {
  return `
.typo { font-family: ${m.font}; font-size: ${m.fontSize}px; line-height: ${m.line}px; width: ${m.contentW}px; }
.typo .u { line-height: ${m.line}px; }
.typo .u.u-sep { height: ${m.sep}px; line-height: ${m.sep}px; font-size: ${Math.min(m.fontSize, m.sep || 1)}px; }
.typo .u.u-tail, .typo .u.u-close { height: 0; line-height: 0; }
.typo .u.u-fence { line-height: ${Math.round(m.line / 2)}px; }
${m.heads.map((h, i) => `.typo .u.u-h${i + 1} { font-size: ${h.size}px; line-height: ${h.line}px; padding-top: ${h.padTop}px; }`).join('\n')}
.typo .u.u-top { padding-top: 0; }
.typo .notes, .typo .note, .typo .gap .notes { font: 400 ${m.note.size}px/${m.note.line}px ${m.font}; }
.typo .notes { width: ${m.contentW}px; padding-top: ${m.note.sep}px; --above: ${m.note.sep}px; }
.typo .note p { ${m.justify ? 'text-align: justify;' : ''} }
.source-box { font: ${m.fontSize}px ${m.font}; }
:root { --x: ${m.x}; --page-w: ${m.pageW}px; --page-h: ${m.pageH}px; --mx: ${m.marginX}px; --my: ${m.marginY}px; --content-w: ${m.contentW}px; --line: ${m.line}px; }
@page { size: ${m.mmW}mm ${m.mmH}mm; margin: 0; }
`
}
