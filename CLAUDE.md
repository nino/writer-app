# Foolscap

@README.md

The README, imported above, describes what the app does and has a map of the files. Update it in the same change when behaviour, a limit or a file’s role changes. This file only has what the README does not.

## Working here

- Claude writes and maintains all the code. The user decides what the app does, so ask about behaviour, not implementation, and describe results in terms of what the app now does.
- Every change gets a `/code-review`. Fix what it finds, and merge to `main` once the change is good. There is no CI, so run the tests yourself before merging.
- Commit subjects are imperative and say what changes for the user. The body, if any, has the behaviour and the reasons that the code does not show.
- User-facing text, comments and docs use curly quotes and apostrophes, and en-dashes. Interface text is in plain British English.

## Setup and tests

`pnpm install` is all the setup there is. In a cloud container, Playwright’s Chromium is already there (do not run `playwright install`; `test/browser.ts` uses it even if Playwright expects a newer one), and the first desktop launch downloads Electron.

| Command | Time | Notes |
|:--|:--|:--|
| `pnpm typecheck && pnpm test` | 3 s | Unit tests only cover modules without DOM |
| `pnpm e2e "part of a name"` | 40 s for all | Starts its own dev server. Failures leave a screenshot in `test/shots/` |
| `xvfb-run -a pnpm e2e:app "part of a name"` | 20 s for all | Builds first. If you start `test/app.ts` or the app directly, run `pnpm bundle` before, as they use `dist/` and `dist-electron/` |
| `pnpm perf [document]` | 1 min for all | Run it alone. In a container, single values can exceed their limit by a few per cent; repeat that document before looking for a cause |

- Which to run: `e2e` for anything in `src/`, `e2e:app` for `electron/`, `files.ts`, `vault.ts`, embedded notes, or anything that uses `window.desktop`, and `perf` for anything that runs on each edit or scroll.
- In `test/e2e.ts`, tests use left-aligned, spaced paragraphs in Source Serif unless their name contains `default`. Test layout changes with justified, indented text as well, since that is what users get.
- `window.foolscap` (dev server, perf build and desktop app) gives tests the `view`, the `layoutField`, `settle()`, and `fresh()` for a layout built from scratch.
- To look at the app: `node test/shot.ts` takes screenshots of the main states, with `pnpm dev --port 5199` running. For the desktop app, launch it as `test/app.ts` does, with `FOOLSCAP_PROFILE` set to a temporary folder so that it has its own settings and session.

## How a change flows through the layout

`layoutField` in `src/layout.ts` is the centre. On each transaction, `build()` parses incrementally (`markdown.ts`), reads the changed blocks into units (`units.ts`), measures them (`measure.ts`, `boxes.ts`), breaks pages (`paginate.ts`) and makes the decorations. `reveal.ts` then hides or shows control characters in the visible part. `settle.ts` later replaces estimates by dispatching `measured`.

## Rules that are easy to break

- **An incremental layout must equal a fresh one.** If a unit starts to depend on something outside its own block, `build()` has to read or compare that too. The “after random edits” tests in `e2e` check this.
- **Units and their `Info` are shared.** Identical lines share one `Info`, and units do not know their position. Whatever affects how a line is measured has to be in its cache key in `lineUnit()`, or clear the cache through `setMetrics()`. The same goes for `renumber()` (lines with footnote numbers) and `boxKey()` in `boxes.ts` (rendered boxes).
- **Screen, measuring sheet and print must typeset identically.** Anything that affects the size of text belongs in `metricsCSS()` or in styles under `.typo`, never only in the editor. New kinds of content have to be drawn both in the editor (`layout.ts`, `reveal.ts`) and as HTML (`render.ts`, `print.ts`), which is used for printing and embedded notes.
- **Moving the cursor must not move other lines or page breaks.** Revealed control characters and open source boxes keep the measured breaks and heights.
- **Embedded notes are units with `virtual: true` and `len: -1`.** They all start at the position of their link, so a position does not identify one. Code that goes through `l.units` or maps positions to units has to allow for them; the same goes for footnotes, which stand elsewhere than where they are written.
- **Pages side by side replace DOM and CodeMirror methods** (`spread.ts`), including private ones. Inside `inStrip()`, coordinates are those of one long column; elsewhere they are real. Code called by CodeMirror that needs real ones uses `onScreen()`. Run the “side by side” tests after updating `@codemirror/view` or working with coordinates or scrolling.
- **The page is scaled for zoom.** `getBoundingClientRect` gives screen pixels, while metrics are in page pixels; `view.scaleY` converts. CodeMirror keeps heights in screen pixels too and ignores small changes of scale, so the scale only changes through `setScale()` in `scale.ts`, which also uses private parts of it. Run the “resizing” tests after updating `@codemirror/view`.
- **HTML from documents is untrusted.** It goes through `clean()` in `boxes.ts`. Text put into HTML goes through `escapeHTML()`.
- **The page has no file access of its own.** The main process checks every path (`check()` in `electron/main.ts`, `inVault()` in `electron/vault.ts`), and stored keys never go to the page.
- **Never lose text.** Saves are queued, compare the file’s modification time first, and fall back to a draft. Read “saving” in `main.ts` before touching this.

## Recipes

- **A setting**: `Settings` and `DEFAULTS` in `settings.ts`, and a field in `index.html` whose `id` and `name` are the key; `panel.ts` does the rest. Add the key to the exceptions in `restore()`, or old stored settings are no longer recognised. If it affects the layout, put it in `Metrics`; if not, apply it in `applySettings()` in `main.ts` before the checks of `name`, as `setSmart()` does, because changes from the settings window usually arrive without a name.
- **A call from the page to the main process**: `Calls` in `electron/bridge.ts`, `preload.ts`, and `handlers` in `electron/main.ts`. The type checker finds a missing one.
- **A menu item**: `Command` in `bridge.ts`, `buildMenu()` in `electron/main.ts`, and `commands` in `setUpDesktop()`.
- **A formatting button**: `BUTTONS` in `format.ts`, a drawing in `icons.ts`, and a `<button>` in `index.html` with the same `id`.
- **One page, three windows**: `index.html` also serves as the settings window (`#settings`) and the outline window (`#outline`) in the desktop app. In a browser, both are part of the page. Changes to either have to work in both forms.
- **Picture sizes, names and markup** (`src/pictures/`, `electron/alttext.ts`) are copied from the `/blog-images` page in the user’s ninoes repository and should stay the same as there.
