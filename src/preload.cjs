const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('shack', {
  onState(cb) {
    ipcRenderer.on('shack:state', (_e, state) => cb(state))
    ipcRenderer.send('shack:hello')
  },
})
