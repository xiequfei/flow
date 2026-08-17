export const name = 'window'
export const inject = ['electron']

export function apply(ctx, config) {
  const { BrowserWindow } = ctx.electron
  const win = new BrowserWindow({
    width: config.width ?? 1280,
    height: config.height ?? 840,
    minWidth: 800,
    minHeight: 520,
    show: false,
    title: config.title ?? 'DeepShack',
    backgroundColor: '#161310',
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    trafficLightPosition: { x: 14, y: 13 },
    autoHideMenuBar: true,
  })
  win.on('close', (e) => {
    if (!ctx.electron.quitting) {
      e.preventDefault()
      win.hide()
    }
  })
  ctx.provide('window', win)
  return () => {
    win.removeAllListeners('close')
    if (!win.isDestroyed()) win.destroy()
  }
}
