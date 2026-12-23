/** What the page and the main process may say to each other. Types only. */

/** What the page may know about the stored keys. */
export interface KeyStatus { any: boolean; missing: string[]; bucket: string; altText: boolean }

/** The cursor or selection, and what is at the top of the window: the line that starts
 * at `line`, scrolled up by `down` pixels of the page. */
export interface Place { anchor: number; head: number; line: number; down: number; left: number }

/** Requests from the page, answered by the main process. */
export interface Calls {
  start(): Promise<{ file: string | null; draft: string; first: boolean; place?: Place }>
  read(path: string): Promise<{ text: string; mtime: number; base: string }>
  mtime(path: string): Promise<number>
  write(path: string, text: string): Promise<number>
  saveAs(name: string): Promise<{ path: string; base: string } | null>
  open(): Promise<void>
  newWindow(draft?: string): Promise<void>
  /** Reports where the cursor is and how far the text is scrolled. */
  place(place: Place): Promise<void>
  title(name: string, edited: boolean): Promise<void>
  confirmClose(name: string): Promise<'save' | 'cancel' | 'discard'>
  close(): Promise<void>
  stay(): Promise<void>
  pdf(name: string): Promise<string | null>
  keys(): Promise<KeyStatus>
  /** Stores keys written as `NAME=value` lines, and checks those for B2. */
  storeKeys(text: string): Promise<KeyStatus>
  forgetKeys(): Promise<KeyStatus>
  /** The code of the worker that encodes pictures. */
  encoder(): Promise<string>
  /** Uploads one file and returns its public address. */
  upload(key: string, bytes: ArrayBuffer): Promise<string>
  altText(key: string): Promise<string>
}

/** Menu items and window events that the page carries out. */
export type Command = 'save' | 'saveAs' | 'setup' | 'pdf' | 'print' | 'undo' | 'redo' | 'find' | 'close' | 'quit'

/** `window.desktop` in the page. */
export interface Desktop extends Calls {
  openDropped(file: File): Promise<void>
  onCommand(f: (command: Command) => void): void
}
