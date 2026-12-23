/** The keys for uploading pictures, encrypted on disk by the system’s keychain. The page never gets to read them. */
import { app, safeStorage } from 'electron'
import fs from 'fs/promises'
import path from 'path'
import type { KeyStatus } from './bridge'

const NEEDED = ['B2_APPLICATION_KEY_ID', 'B2_APPLICATION_KEY', 'BUCKET_NAME', 'BUCKET_URL'] as const
const NAMES = [...NEEDED, 'ANTHROPIC_API_KEY'] as const
export type Keys = Partial<Record<(typeof NAMES)[number], string>>

const file = () => path.join(app.getPath('userData'), 'keys')

export async function readKeys(): Promise<Keys> {
  let stored: Buffer
  try { stored = await fs.readFile(file()) } catch { return {} }
  try { return JSON.parse(safeStorage.decryptString(stored)) } catch { throw new Error('The stored keys can’t be read any more. Enter them again in the settings.') }
}

/** Reads `NAME=value` lines, as in an .env file. */
function parse(text: string): Keys {
  const keys: Keys = {}
  for (const raw of text.split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?(\w+)\s*=\s*(.*?)\s*$/.exec(raw)
    const name = NAMES.find(n => n === m?.[1])
    if (name) keys[name] = m![2].replace(/^(["'])(.*)\1$/, '$2')
  }
  return keys
}

/** Adds the keys in `text` to the ones already there. An empty value removes one. */
export async function storeKeys(text: string): Promise<Keys> {
  const added = parse(text)
  if (!Object.keys(added).length) throw new Error(`There is no key in that text. Write one per line, like ${NEEDED[0]}=…`)
  if (added.BUCKET_URL && !/^https?:\/\/[^\s/]+/.test(added.BUCKET_URL)) throw new Error('BUCKET_URL has to be a web address, starting with https://')
  if (added.BUCKET_URL && !added.BUCKET_URL.endsWith('/')) added.BUCKET_URL += '/'
  if (!safeStorage.isEncryptionAvailable()) throw new Error('This computer offers no way to store keys safely.')
  const old = await readKeys().catch(() => ({}))
  const keys: Keys = Object.fromEntries(Object.entries({ ...old, ...added }).filter(([, v]) => v))
  await fs.writeFile(file(), safeStorage.encryptString(JSON.stringify(keys)), { mode: 0o600 })
  return keys
}

export const forgetKeys = () => fs.rm(file(), { force: true })

export const missing = (keys: Keys) => NEEDED.filter(n => !keys[n])
export const status = (keys: Keys): KeyStatus => ({ any: Object.keys(keys).length > 0, missing: missing(keys), bucket: keys.BUCKET_NAME ?? '', altText: !!keys.ANTHROPIC_API_KEY })
