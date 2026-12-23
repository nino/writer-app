/** The settings as they are kept between starts. All windows share them. */
import { chosen, restore, DEFAULTS, type Settings } from './settings'

export const SETTINGS_KEY = 'foolscap.settings'
export function storedSettings(): Settings {
  try { return restore(localStorage.getItem(SETTINGS_KEY)) } catch { return { ...DEFAULTS } }
}

/** The settings of this window. */
export const settings: Settings = storedSettings()

/** Stores one of them, and leaves the others as another window may have set them. */
export function keepSetting<K extends keyof Settings>(name: K) {
  const all = storedSettings()
  all[name] = settings[name]
  try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(chosen(all))) } catch { /* not kept */ }
}
