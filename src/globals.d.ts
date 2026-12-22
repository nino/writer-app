import type { EditorView } from '@codemirror/view'
import type { Desktop } from '../electron/bridge'
import type { layoutField } from './layout'

declare global {
  /** Present in the desktop app only. */
  var desktop: Desktop | undefined
  /** For the end-to-end tests. */
  var foolscap: { view: EditorView; layoutField: typeof layoutField }
}
