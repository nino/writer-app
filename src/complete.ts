/** Suggests files after `[[`. */
import { acceptCompletion, autocompletion, pickedCompletion, type Completion, type CompletionContext, type CompletionResult } from '@codemirror/autocomplete'
import { keymap, tooltips, type EditorView } from '@codemirror/view'
import { Prec, type EditorState } from '@codemirror/state'
import { layoutField, openBox, unitAt } from './layout'
import { getVault } from './vault'
import { baseName, folderOf, suggest, withoutMd } from './wiki'

/** Whether brackets at `pos` can be a link. The source of a box has an editor of its own, without a layout.
 * What is typed there reaches the document too, which must not show a second list. */
function canLink(state: EditorState, pos: number): boolean {
  if (!state.field(layoutField, false)) return true
  if (state.field(openBox)) return false
  const { u, from } = unitAt(state, pos), at = pos - from
  return !u.box && u.kind !== 'code' && u.kind !== 'fence' && !u.info?.inline.marks.some(m => m.cls === 't-code' && m.from < at && m.to >= at)
}

/** Puts in the shortest link that is not ambiguous, and goes on after its brackets. */
function insert(view: EditorView, chosen: Completion, from: number, to: number) {
  const vault = getVault()
  if (!vault) return
  const { doc } = view.state, line = doc.lineAt(to), name = vault.linkTo(chosen.detail! + chosen.label)
  // In a link that is complete already, only the name of the file is replaced.
  const rest = /^([^[\]|#]*)(\]\]|[|#][^[\]]*\]\])/.exec(line.text.slice(to - line.from))
  view.dispatch({
    changes: { from, to: to + (rest?.[1].length ?? 0), insert: rest ? name : name + ']]' },
    selection: { anchor: from + name.length + (rest && rest[2] !== ']]' ? 0 : 2) },
    scrollIntoView: true, userEvent: 'input.complete', annotations: pickedCompletion.of(chosen),
  })
}

function look(state: EditorState, pos: number): CompletionResult | null {
  const line = state.doc.lineAt(pos), m = /\[\[([^[\]|#^]*)$/.exec(line.text.slice(0, pos - line.from)), vault = getVault()
  if (!m || !vault || !canLink(state, pos)) return null
  const options = suggest(vault, m[1]).map((f): Completion => ({ label: baseName(f), detail: folderOf(f), displayLabel: withoutMd(baseName(f)), apply: insert }))
  return options.length ? { from: pos - m[1].length, options, filter: false, update: (_r, _from, to, cx) => look(cx.state, to) } : null
}

export const linkSuggestions = [
  Prec.highest(keymap.of([{ key: 'Tab', run: acceptCompletion }])),
  autocompletion({
    override: [(cx: CompletionContext) => look(cx.state, cx.pos)],
    icons: false, activateOnTypingDelay: 0, interactionDelay: 0, maxRenderedOptions: 50,
    addToOptions: [{ position: 80, render: c => {
      const el = document.createElement('span')
      el.className = 'folder'
      el.textContent = (c.detail ?? '').replace(/\/$/, '')
      return el
    } }],
  }),
  // Outside the page, which is scaled.
  tooltips({ parent: document.body }),
]
