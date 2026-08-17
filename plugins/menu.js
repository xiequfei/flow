export const name = 'menu'
export const inject = ['electron']

export function apply(ctx) {
  const { Menu } = ctx.electron
  const template = [
    {
      role: 'appMenu',
      submenu: [
        { role: 'about' },
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { label: 'Quit DeepShack', accelerator: 'CmdOrCtrl+Q', click: () => ctx.electron.quit() },
      ],
    },
    { role: 'editMenu' },
    { role: 'viewMenu' },
    { role: 'windowMenu' },
  ]
  if (process.platform !== 'darwin') {
    template.shift()
    template.unshift({
      label: 'File',
      submenu: [{ label: 'Quit', accelerator: 'CmdOrCtrl+Q', click: () => ctx.electron.quit() }],
    })
  }
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
  return () => Menu.setApplicationMenu(null)
}
