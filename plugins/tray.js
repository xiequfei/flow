import fs from 'node:fs'
import path from 'node:path'

export const name = 'tray'
export const inject = ['electron', 'window', 'root']

export function apply(ctx) {
  const { Tray, Menu, nativeImage } = ctx.electron
  const iconPath = path.join(ctx.root, 'assets', 'tray.png')
  const icon = fs.existsSync(iconPath)
    ? nativeImage.createFromPath(iconPath)
    : nativeImage.createFromDataURL(
        'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAADUlEQVR4nGP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      )
  if (process.platform === 'darwin') icon.setTemplateImage(true)
  const tray = new Tray(icon)
  tray.setToolTip('DeepShack')
  const items = []
  const rebuild = () => {
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: 'Show DeepShack', click: () => { ctx.window.show(); ctx.window.focus() } },
        ...items,
        { type: 'separator' },
        { label: 'Quit', click: () => ctx.electron.quit() },
      ]),
    )
  }
  rebuild()
  ctx.provide('tray', {
    add(spec) {
      items.push(spec)
      rebuild()
      return () => {
        const i = items.indexOf(spec)
        if (i >= 0) items.splice(i, 1)
        rebuild()
      }
    },
  })
  return () => tray.destroy()
}
