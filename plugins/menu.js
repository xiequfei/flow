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
    {
      label: 'Accounts',
      submenu: [
        { label: 'Sign in SuperGrok Heavy', click: () => ctx.get('oauth')?.grok?.login() },
        { label: 'Sign in ChatGPT / Codex', click: () => ctx.get('oauth')?.chatgpt?.login() },
        { label: 'Sign in Claude', click: () => ctx.get('oauth')?.claude?.login() },
        { type: 'separator' },
        { label: 'Sign out SuperGrok Heavy', click: () => ctx.get('oauth')?.grok?.logout() },
        { label: 'Sign out ChatGPT / Codex', click: () => ctx.get('oauth')?.chatgpt?.logout() },
        { label: 'Sign out Claude', click: () => ctx.get('oauth')?.claude?.logout() },
      ],
    },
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
