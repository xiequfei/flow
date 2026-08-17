import { app, BrowserWindow, WebContentsView, Tray, Menu, nativeImage, shell, ipcMain, dialog, Notification, clipboard } from 'electron'

export const name = 'electron'
export async function apply(ctx) {
  await app.whenReady()
  const api = {
    app,
    BrowserWindow,
    WebContentsView,
    Tray,
    Menu,
    nativeImage,
    shell,
    ipcMain,
    dialog,
    Notification,
    clipboard,
    quitting: false,
    quit() {
      api.quitting = true
      Promise.resolve(ctx.dispose()).finally(() => app.quit())
    },
  }
  ctx.provide('electron', api)
  app.on('before-quit', () => {
    api.quitting = true
  })
  app.on('activate', () => {
    ctx.get('window')?.show()
  })
}
