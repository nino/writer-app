# Foolscap (working title)

A desktop app for writing markdown on real pages. You see A4 sheets (or another size) and a page count; the file on disk is plain markdown.

## Running it

```bash
pnpm install
pnpm app      # build and start the desktop app
pnpm dist     # package it for the system you are on, into release/
```

`pnpm dev` serves the same editor in a browser. For live reloading in the desktop shell, run `pnpm bundle` once and start it with `FOOLSCAP_DEV=http://localhost:5173 pnpm electron .` next to the dev server.

The packaged app registers for `.md` and `.markdown` files. Builds are not signed.

## How it behaves

- **Control characters** (`*`, `**`, `` ` ``, link addresses, small inline HTML tags) are hidden until the cursor touches them. The line they are on may then run past the right margin. No other line moves and page breaks stay put.
- **Block marks** (`#`, `>`, `-`) hang to the left of the text and take up no width.
- **HTML blocks, tables, standalone images, comments and front matter** open their source in a box on top of the page. The rendered version keeps its place and height until the box closes. Escape or moving the cursor out closes it.
- **Return** inserts a blank line and so starts a new paragraph. Shift-Return makes a line break (`\` at the end of the line).
- **Single newlines** in a file are shown as line breaks, as Obsidian does. Hard-wrapped files will therefore look hard-wrapped.
- **`\newpage`** or `<!-- pagebreak -->` on its own line forces a new page.
- **Page setup** has paper size, margins, typeface, line spacing, justified text, and either space between paragraphs or a first-line indent. With indents, a paragraph after a heading, list, table or empty line starts flush left. The settings belong to the app and are not written into files.
- Files are saved about a second after you stop typing. If another program changed the file in the meantime, the app asks instead of overwriting it.

## How it works

The markdown text in the CodeMirror editor is the only document state.

| File | Role |
|:--|:--|
| `src/markdown.ts` | Parses the text into lines, boxes and inline marks |
| `src/units.ts` | Combines those with cached measurements |
| `src/measure.ts` | Typesets each line without control characters on a hidden sheet, and reads its line breaks |
| `src/paginate.ts` | Page breaking: widows, orphans, headings, forced breaks. No DOM |
| `src/layout.ts` | Reruns the above on each change and draws the gaps between sheets |
| `src/reveal.ts` | Hides and shows control characters, pinning line breaks to the measured ones |
| `src/sourcebox.ts` | The floating source editor |
| `src/print.ts` | Printed pages and PDF, from the same layout |
| `src/files.ts` | Files on disk, in the desktop app or a browser |
| `electron/` | Windows, menus, dialogs, file access. `bridge.ts` has the types both sides share |

It uses Electron because page breaks depend on the browser engine's text layout. Bundling Chromium and the fonts gives the same breaks on every machine.

## Tests

```bash
pnpm test         # page breaking
pnpm e2e      # the editor, in Chromium
pnpm e2e:app  # the desktop app
```

The last two run TypeScript directly, which needs Node 22.18 or later. The editor tests use Playwright’s Chromium: `pnpm playwright install chromium`.

## Known limits

- A table, image or HTML block never splits. One taller than a page is cut off at the bottom of that page.
- Justified text has no hyphenation, so narrow columns can get wide spaces.
- Footnotes and maths are shown as plain text.
