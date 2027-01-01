# Foolscap (working title)

A desktop app for writing markdown on real pages. You see A4 sheets (or another size) and a page count; the file on disk is plain markdown.

## Running it

```bash
pnpm install
pnpm app      # build and start the desktop app
pnpm package  # package it into release/, without an installer
pnpm dist     # the same, with an installer
pnpm install-app  # on a Mac: install the dependencies, package the app and install it
```

`pnpm dev` serves the same editor in a browser. For live reloading in the desktop shell, run `pnpm bundle` once and start it with `FOOLSCAP_DEV=http://localhost:5173 pnpm electron .` next to the dev server.

To update the app on a Mac, quit it and run `git pull && pnpm install-app`. This replaces the installed version, in `/Applications` for administrators and in `~/Applications` for other users.

The packaged app registers for `.md`, `.markdown` and `.txt` files. On macOS you can drop them on its Dock icon. `pnpm app` runs inside Electron’s own app, whose Dock icon does not accept them. Builds are not signed.

The icon is a small 3D scene in `build/icon.glsl`: a pad of yellow paper in a fool’s cap. `pnpm icon` draws it again after a change, which takes some minutes without a graphics card; `pnpm icon draft` is quicker and grainy. 16 and 32 pixels have simpler versions of their own.

From macOS 26, the system puts every app icon that is not a rounded square onto a grey one. Icons set by hand in the Finder’s Info window are exempt, so `pnpm install-app` sets the icon in the same way. `pnpm package` and `pnpm dist` do not. There, and wherever macOS ignores icons set by hand, the app’s own icon shows. If it was built on a Mac with Xcode 26, that is a Liquid Glass version in the usual shape, whose layers are in `build/icon.icon` and can be opened with Icon Composer.

## How it behaves

- **Control characters** (`*`, `**`, `` ` ``, link addresses, small inline HTML tags) are hidden until the cursor touches them. The line they are on may then run past the right margin. No other line moves and page breaks stay put.
- **Block marks** (`#`, `>`, `-`) hang to the left of the text and take up no width.
- **Paragraphs that start with a tag and contain a picture**, such as `<a><picture>…</picture></a>`, count as HTML blocks. Markdown between the tags still works.
- **Front matter** shows its `title` as a large, centred heading and the other attributes as a table. YAML with a mistake in it shows as plain text.
- **HTML blocks, tables, standalone images, comments and front matter** open their source in a box on top of the page. The rendered version keeps its place and height until the box closes. Escape or moving the cursor out closes it.
- **Footnotes** (`[^label]` in the text, and a paragraph `[^label]: …` anywhere in the file) are numbered in order and stand at the foot of the page. A line moves to the next page together with its footnotes; one longer than a third of a page can be split. Clicking a footnote opens its source, and so does clicking its number with ⌘ or Ctrl. Escape goes back to the text. The toolbar button adds one. A footnote that nothing refers to is shown where it is written.
- **Return** inserts a blank line and so starts a new paragraph. Shift-Return makes a line break (`\` at the end of the line).
- **⌥↑ and ⌥↓** (Alt on other systems) move the cursor to the start or end of the paragraph, then on to the next one. With Shift, they select. They pass over tables, pictures and other blocks that open in a box; inside such a box, they move by lines.
- **Single newlines** in a file are shown as line breaks, as Obsidian does. Hard-wrapped files will therefore look hard-wrapped.
- **Horizontal rules** (`---`, or `<hr>` in HTML) are lines half as wide as the text, in its middle. An `<hr>` can set another `width`.
- **`\newpage`** or `<!-- pagebreak -->` on its own line forces a new page.
- **The toolbar** has headings, bold, italic, strikethrough, code, quotations and code blocks. The shortcuts are in the buttons’ tooltips. Without a selection, inline styles apply to the word at the cursor, or to what is typed next.
- **A right click** has cut, copy and paste, and for a misspelled word the suggestions and *Learn Spelling* (on other systems *Add to Dictionary*).
- **The outline** lists the headings, including those in HTML blocks, with their pages, and marks the one the cursor is under. A click goes there; the arrow keys go through them. The toolbar button opens and closes it (⇧⌘O or Ctrl-Shift-O in the desktop app). It is one window for all documents, shows the one used last, and hides while another app is in use.
- **The status bar** has the current page, the number of pages, the word count and the zoom. *Fit* makes the page as wide as the window, up to 100%.
- **Quotes, dashes and ellipses** become typographic while you type: `"` and `'` turn into “ ” ‘ ’, `--` into –, `---` into — and `...` into …. Undo gives back what was typed. *Settings* can turn this off, and has buttons that convert the whole document in either direction. Code, link addresses, HTML tags and front matter are left alone.
- **Pictures** dropped on the page or pasted are uploaded to Backblaze B2 (desktop app only), in the sizes and formats of the `/blog-images` page in ninoes. Their HTML goes into the text once the upload is complete; until then a mark shows the place. Alt text can be typed in the window that opens, or written by Claude.
- **The keys for that** are entered in *Settings*, one `NAME=value` per line: `B2_APPLICATION_KEY_ID`, `B2_APPLICATION_KEY`, `BUCKET_NAME`, `BUCKET_URL` and, for alt text, `ANTHROPIC_API_KEY`. They are encrypted with the system’s keychain and the page cannot read them back. B2’s master key does not work; make an application key that can write to the bucket.
- **Settings** has paper size, margins, typeface, line spacing, justified text, and either a first-line indent or space between paragraphs. Text is justified, indented and set in Times New Roman by default. Code is set in Courier Prime, with lower-case letters nine tenths as tall as those of the text. Justified paragraphs are broken into lines as a whole (Knuth–Plass), so that word spaces are as even as possible; an edit can therefore move earlier line breaks of the same paragraph. Long words in them are hyphenated, for English, German, French or Spanish. Text in scripts such as Arabic, Thai or Chinese is left to the browser’s line breaking. With indents, a paragraph after a heading, list, table or empty line starts flush left. *Pages side by side* shows as many pages in a row as the window has room for at the current zoom. The settings belong to the app and are not written into files. The desktop app’s windows draw their own frames, so that they look the same on every system. There is one settings window for all documents, and a change applies to all of them. Its buttons that convert quotes, dashes and ellipses work on the document used last.
- **Links to other files** (`[[note]]`, `[[note|alias]]`, `[[note#Heading]]`, `[[note#^block]]`) work as in Obsidian, in the desktop app. A click opens the file in a window of its own; other kinds of files open in their own program. The vault is the closest folder around the document with an `.obsidian` folder in it, or else just the document’s own folder. A name without a path is enough. If several files have it, those in or below the document’s folder come first, then the one with the shortest path. Links that lead nowhere are grey, and a click on one creates nothing. While the cursor is in a link, ⌘ or Ctrl opens it.
- **Typing `[[`** suggests files. Return or Tab puts in the name, with its folder if the name alone would be ambiguous.
- **`![[picture.png]]`** on a line of its own shows the picture, `![[picture.png|300]]` 300 pixels wide.
- **`![[note]]`** on a line of its own shows the whole note there, and `![[note#Heading]]` a part of it. Its text runs on over the pages like that of the document, and counts for page numbers, words, footnotes, the outline and printing. It cannot be edited there: a double click opens the file, and a click on its name in the margin opens the link. Changes to embedded files show when the window is used again.
- **The Window menu** lists the open documents and marks the one used last. Choosing one brings its window to the front. Documents with the same name also show their folder. (Desktop app only.)
- **Quitting and starting again** brings back all windows with their sizes, positions, cursors and scroll positions. Texts that are not in a file yet come back too, so quitting does not ask about them; closing their window does. A window closed before quitting stays closed. The list is in `session.json` in the app’s data folder.
- Files are saved about a second after you stop typing. If another program changed the file in the meantime, the app asks instead of overwriting it.

## How it works

The markdown text in the CodeMirror editor is the only document state.

| File | Role |
|:--|:--|
| `src/markdown.ts` | Parses the text into lines, boxes and inline marks |
| `src/units.ts` | Combines those with cached measurements into units, one per line or box |
| `src/measure.ts` | Typesets each line without control characters on a hidden sheet, and reads its line breaks |
| `src/linebreak.ts` | Knuth–Plass line breaking. No DOM |
| `src/justify.ts` | Finds the widths and possible breaks of a justified paragraph for it |
| `src/paginate.ts` | Page breaking: widows, orphans, headings, forced breaks. No DOM |
| `src/footnotes.ts` | Numbers the footnotes and finds the line each belongs to |
| `src/layout.ts` | Updates the above after each change and draws the gaps between sheets |
| `src/settle.ts` | Measures the parts far from the screen in the background |
| `src/reveal.ts` | Hides and shows control characters, pinning line breaks to the measured ones |
| `src/format.ts` | Inline styles, headings, quotations and code blocks |
| `src/hyphenate.ts` | Finds where words can be hyphenated |
| `src/quotes.ts`, `src/smart.ts` | Typographic quotes, dashes and ellipses: what to change, and doing so in the editor |
| `src/pictures/` | Encodes pictures in workers and inserts their HTML. The worker is built as a file of its own, `encoder.js`, and read on first use |
| `src/icons.ts` | The toolbar’s icons, as pixels in text |
| `src/sourcebox.ts` | The floating source editor |
| `src/print.ts` | Printed pages and PDF, from the same layout |
| `src/panel.ts`, `src/stored.ts` | The settings: their form or window, and how windows share them |
| `src/outline.ts` | The outline: reading it from the layout, and its window |
| `src/spread.ts` | Pages in rows: the browser draws them as columns, while the editor goes on seeing one long strip |
| `src/scale.ts` | Tells the editor the exact scale of the page, which it would only notice roughly |
| `src/wiki.ts` | Links between files: how they are written, which file they mean, and what to suggest. No DOM |
| `src/vault.ts` | The files around the document, and the texts of embedded notes |
| `src/embeds.ts`, `src/embedded.ts` | Embedded notes: their lines as units of the layout, and drawing them |
| `src/complete.ts` | The suggestions after `[[` |
| `src/files.ts` | Files on disk, in the desktop app or a browser |
| `electron/` | Windows, menus, dialogs, file access. `bridge.ts` has the types both sides share |
| `electron/vault.ts` | Finds the vault, lists and reads its files, and refuses all others |
| `electron/session.ts` | The open windows, for the next start, and keeping them on the screen |
| `electron/contextmenu.ts` | What a right click shows |
| `electron/palette.ts` | When and where the outline window shows |
| `electron/keys.ts`, `b2.ts`, `alttext.ts` | The stored keys, uploads, and alt text from Claude |

An edit costs about the same in a long document as in a short one:

- Only blocks whose syntax tree changed are read and measured again. Units do not know their position, so the others are reused as they are.
- When a lot changes at once (opening a file, changing the margins), the part on screen is measured immediately and the rest is estimated at first. The page count can change until the background work is done.
- The end-to-end tests make random edits and compare the layout with one built from scratch.

It uses Electron because page breaks depend on the browser engine's text layout. Bundling Chromium and the fonts gives the same breaks on every machine. The exception is Times New Roman, which may not be bundled: where it is not installed, Tinos takes its place, a free font with the same letter widths.

## Tests

```bash
pnpm test     # page breaking and parsing
pnpm e2e      # the editor, in Chromium
pnpm e2e:app  # the desktop app (on Linux without a display: xvfb-run)
pnpm perf     # how long every operation takes, on ten difficult documents
pnpm test:all # all of these
```

`pnpm perf` prints a table and fails if an operation exceeds its limit in `test/perf.ts`. Typing has to fit in one 60 Hz frame (16 ms). `pnpm perf novel` measures one document only, and `PERF_SLACK=2` doubles the limits for a slow machine. Close other programs first.

The last three run TypeScript directly, which needs Node 22.18 or later. The editor tests use Playwright’s Chromium: `pnpm playwright install chromium`, also after each update of Playwright.

## Known limits

- A table, image or HTML block never splits. One taller than a page is cut off at the bottom of that page.
- A single paragraph of many thousands of words responds more slowly (25 to 50 ms per keystroke at 14,000 words), because it is redrawn as a whole.
- Maths is shown as plain text. References to footnotes inside tables and HTML are too, and a footnote itself can contain paragraphs, but no lists, code blocks or pictures.
- Pictures and notes embedded in the middle of a line, a list or a quotation show as links.
- In a word that is split between two pages, the spell-checker sees two words.
- The search does not look inside embedded notes, and the suggestions do not know the `aliases` in front matter.
