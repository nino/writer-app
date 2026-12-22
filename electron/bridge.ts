/** What the page and the main process may say to each other. Types only. */

/** Requests from the page, answered by the main process. */
export interface Calls {
  start(): Promise<{ file: string | null; draft: string; first: boolean }>
  read(path: string): Promise<{ text: string; mtime: number; base: string }>
  mtime(path: string): Promise<number>
  write(path: string, text: string): Promise<number>
  saveAs(name: string): Promise<{ path: string; base: string } | null>
  open(): Promise<void>
  newWindow(draft?: string): Promise<void>
  title(name: string, edited: boolean): Promise<void>
  confirmClose(name: string): Promise<'save' | 'cancel' | 'discard'>
  close(): Promise<void>
  stay(): Promise<void>
  pdf(name: string): Promise<string | null>
}

/** Menu items and window events that the page carries out. */
export type Command = 'save' | 'saveAs' | 'setup' | 'pdf' | 'print' | 'undo' | 'redo' | 'find' | 'close'

/** `window.desktop` in the page. */
export interface Desktop extends Calls {
  openDropped(file: File): Promise<void>
  onCommand(f: (command: Command) => void): void
}
