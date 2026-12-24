/** What a right click shows. Electron has no such menu of its own. */
import { Menu, type BrowserWindow, type MenuItemConstructorOptions } from 'electron'

const isMac = process.platform === 'darwin'

export function addContextMenu(win: BrowserWindow) {
  const page = win.webContents
  page.on('context-menu', (_e, p) => {
    const { editFlags: can } = p, selected = !!p.selectionText.trim()
    const groups: MenuItemConstructorOptions[][] = []
    if (p.isEditable && p.misspelledWord) {
      const word = p.misspelledWord
      groups.push(
        p.dictionarySuggestions.length
          ? p.dictionarySuggestions.map(s => ({ label: s, click: () => page.replaceMisspelling(s) }))
          : [{ label: 'No suggestions', enabled: false }],
        [{ label: isMac ? 'Learn Spelling' : 'Add to Dictionary', click: () => { page.session.addWordToSpellCheckerDictionary(word) } }],
      )
    }
    if (isMac && selected) {
      const text = p.selectionText.trim().replace(/\s+/g, ' ')
      groups.push([{ label: `Look Up “${text.length > 30 ? text.slice(0, 29) + '…' : text}”`, click: () => page.showDefinitionForSelection() }])
    }
    if (p.isEditable) {
      groups.push(
        [{ role: 'cut', enabled: can.canCut }, { role: 'copy', enabled: can.canCopy }, { role: 'paste', enabled: can.canPaste }],
        [{ role: 'selectAll', enabled: can.canSelectAll }],
      )
    } else if (selected) groups.push([{ role: 'copy', enabled: can.canCopy }])
    if (!groups.length) return
    const items = groups.flatMap((g, i): MenuItemConstructorOptions[] => i ? [{ type: 'separator' }, ...g] : g)
    // With the frame, macOS adds its own items, such as Services.
    Menu.buildFromTemplate(items).popup({ window: win, frame: p.frame ?? undefined, sourceType: p.menuSourceType })
  })
}
