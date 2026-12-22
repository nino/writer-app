const { contextBridge, ipcRenderer, webUtils } = require('electron')
const call = name => (...args) => ipcRenderer.invoke(name, ...args)

contextBridge.exposeInMainWorld('desktop', {
  ...Object.fromEntries(['start', 'read', 'mtime', 'write', 'saveAs', 'open', 'newWindow', 'title', 'confirmClose', 'close', 'stay', 'pdf'].map(n => [n, call(n)])),
  openDropped: file => ipcRenderer.invoke('openDropped', webUtils.getPathForFile(file)),
  onCommand: f => ipcRenderer.on('command', (_e, name) => f(name)),
})
