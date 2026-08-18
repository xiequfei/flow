const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('shack', {
  onState(cb) {
    ipcRenderer.on('shack:state', (_e, state) => cb(state))
    ipcRenderer.send('shack:hello')
  },
  toggleSide() {
    ipcRenderer.send('shack:side-toggle')
  },
  openFile() {
    ipcRenderer.send('shack:preview-open')
  },
  dropFile(p) {
    ipcRenderer.send('shack:preview-path', p)
  },
  onPreview(cb) {
    ipcRenderer.on('shack:preview', (_e, doc) => cb(doc))
    ipcRenderer.send('shack:preview-hello')
  },
  toggleAccount(id) {
    ipcRenderer.send('shack:oauth', id)
  },
})
