const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('shack', {
  onState(cb) {
    ipcRenderer.on('shack:state', (_e, state) => cb(state))
    ipcRenderer.send('shack:hello')
  },
  login(id) {
    ipcRenderer.send('shack:oauth', { id, op: 'login' })
  },
  logout(id) {
    ipcRenderer.send('shack:oauth', { id, op: 'logout' })
  },
})
