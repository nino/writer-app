/** What the page and the main process may say to each other. Types only. */

/** What the page may know about the stored keys. */
export interface KeyStatus { any: boolean; missing: string[]; bucket: string; altText: boolean }

/** The cursor or selection, and what is at the top of the window: the line that starts
 * at `line`, scrolled up by `down` pixels of the page. */
export interface Place { anchor: number; head: number; line: number; down: number; left: number }

export interface Heading { text: string; level: number; pos: number; page: number }
/** The headings of a document, and which of them the cursor is under, or -1. */
export interface Outline { items: Heading[]; current: number }

/** Requests from the page, answered by the main process. */
export interface Calls {
  start(): Promise<{ file: string | null; draft: string; first: boolean; place?: Place; /** Whether the window fills the screen. */ filled: boolean; mac: boolean; /** Whether the outline is open. */ outline: boolean }>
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
  /** The buttons in the title bar, which the page draws. */
  minimize(): Promise<void>
  /** Fills the screen with the window, or gives it back its size. */
  maximize(): Promise<void>
  resize(width: number, height: number): Promise<void>
  /** Shows the menu below a place in the window, where the system has no menu bar of its own. */
  menu(x: number, y: number): Promise<void>
  /** Opens the settings window, or brings it to the front. `at` is a place in the calling window. */
  settings(at?: { x: number; y: number }, part?: 'uploads'): Promise<void>
  /** Sent by the settings window: the size it needs. */
  fit(width: number, height: number): Promise<void>
  /** Sent by the settings window: which document its buttons are for, and how many are open. */
  front(): Promise<{ name: string; count: number }>
  /** Sent by the settings window: converts the quotes and dashes of that document. */
  convert(how: Conversion): Promise<number | null>
  /** The document’s answer to that: the number of changes. */
  converted(n: number): Promise<void>
  /** Sent by the settings window: a menu item that is meant for that document. */
  relay(command: Command): Promise<void>
  /** Opens or closes the outline window. */
  toggleOutline(): Promise<void>
  /** Sent by each document while that window is open. */
  outline(o: Outline): Promise<void>
  /** Sent by the outline window: what to show at first, and that it does. */
  watchOutline(): Promise<Outline | null>
  outlineReady(): Promise<void>
  /** Sent by the outline window: goes to a place in the document, and gives the document the focus unless it should `stay`. */
  jump(pos: number | null, stay: boolean): Promise<void>
}

/** Menu items and window events that the page carries out. */
export type Command = 'save' | 'saveAs' | 'setup' | 'pdf' | 'print' | 'undo' | 'redo' | 'find' | 'close' | 'quit' | 'uploads' | 'filled' | 'framed' | 'outlined' | 'unoutlined' | Conversion
export type Conversion = 'smarten' | 'plainen'

/** `window.desktop` in the page. */
export interface Desktop extends Calls {
  openDropped(file: File): Promise<void>
  onCommand(f: (command: Command) => void): void
  onOutline(f: (o: Outline | null) => void): void
  onJump(f: (pos: number) => void): void
}
