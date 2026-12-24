import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type { Calls, Command, Desktop, Outline } from './bridge'

const call = <K extends keyof Calls>(name: K) =>
  ((...args: unknown[]) => ipcRenderer.invoke(name, ...args)) as unknown as Calls[K]

const desktop: Desktop = {
  start: call('start'),
  read: call('read'),
  mtime: call('mtime'),
  write: call('write'),
  saveAs: call('saveAs'),
  open: call('open'),
  newWindow: call('newWindow'),
  place: call('place'),
  title: call('title'),
  confirmClose: call('confirmClose'),
  close: call('close'),
  stay: call('stay'),
  pdf: call('pdf'),
  keys: call('keys'),
  storeKeys: call('storeKeys'),
  forgetKeys: call('forgetKeys'),
  encoder: call('encoder'),
  upload: call('upload'),
  altText: call('altText'),
  minimize: call('minimize'),
  maximize: call('maximize'),
  resize: call('resize'),
  menu: call('menu'),
  settings: call('settings'),
  fit: call('fit'),
  front: call('front'),
  convert: call('convert'),
  converted: call('converted'),
  relay: call('relay'),
  toggleOutline: call('toggleOutline'),
  outline: call('outline'),
  watchOutline: call('watchOutline'),
  outlineReady: call('outlineReady'),
  jump: call('jump'),
  openDropped: file => ipcRenderer.invoke('openDropped', webUtils.getPathForFile(file)),
  onCommand: f => { ipcRenderer.on('command', (_e, name: Command) => f(name)) },
  onOutline: f => { ipcRenderer.on('outline', (_e, o: Outline | null) => f(o)) },
  onJump: f => { ipcRenderer.on('jump', (_e, pos: number) => f(pos)) },
}
contextBridge.exposeInMainWorld('desktop', desktop)
