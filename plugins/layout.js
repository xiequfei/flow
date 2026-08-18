import path from 'node:path'

const HEADER = 44

export const name = 'layout'
export const inject = ['electron', 'window', 'root']

export function apply(ctx) {
  const { WebContentsView, ipcMain } = ctx.electron
  const win = ctx.window
  const preload = path.join(ctx.root, 'src', 'preload.cjs')
  const chrome = new WebContentsView({
    webPreferences: { sandbox: true, contextIsolation: true, preload },
  })
  const main = new WebContentsView({
    webPreferences: { sandbox: true, contextIsolation: true },
  })
  const side = new WebContentsView({
    webPreferences: { sandbox: true, contextIsolation: true, preload },
  })
  const rail = new WebContentsView({
    webPreferences: { sandbox: true, contextIsolation: true, preload },
  })
  win.contentView.addChildView(chrome)
  win.contentView.addChildView(rail)
  win.contentView.addChildView(main)
  win.contentView.addChildView(side)

  let sideWidth = 0
  let railWidth = 0
  const place = () => {
    const [width, height] = win.getContentSize()
    const h = Math.max(0, height - HEADER)
    const sideW = sideWidth <= 0 ? 0 : Math.min(sideWidth, Math.max(28, width - 400))
    const railW = railWidth <= 0 ? 0 : Math.min(railWidth, Math.max(44, width - 400))
    chrome.setBounds({ x: 0, y: 0, width, height: HEADER })
    rail.setBounds({ x: 0, y: HEADER, width: railW, height: h })
    main.setBounds({ x: railW, y: HEADER, width: Math.max(0, width - sideW - railW), height: h })
    side.setBounds({ x: width - sideW, y: HEADER, width: sideW, height: h })
  }
  const setSideWidth = (w) => {
    sideWidth = Math.max(0, Number(w) || 0)
    place()
  }
  const setRailWidth = (w) => {
    railWidth = Math.max(0, Number(w) || 0)
    place()
  }
  win.on('resize', place)
  place()

  let lastState = { harness: null, oauth: [] }
  const paint = (view, payload) => {
    if (view.webContents.isDestroyed()) return
    try {
      view.webContents.send('shack:state', payload)
    } catch {}
  }
  const send = (state) => {
    lastState = state
    paint(chrome, state)
    paint(rail, state)
  }
  const onHello = (e) => {
    if (e.sender === chrome.webContents || e.sender === rail.webContents) send(lastState)
  }
  ipcMain.on('shack:hello', onHello)
  chrome.webContents.loadFile(path.join(ctx.root, 'plugins', 'chrome.html'))
  chrome.webContents.once('did-finish-load', () => {
    send(lastState)
    if (!win.isDestroyed() && !win.isVisible()) win.show()
  })

  const loadMain = (url) => {
    main.webContents.loadURL(url)
  }
  const showMessage = (title, body = '') => {
    const html = `<!doctype html><meta charset="utf-8"><body style="margin:0;background:#161310;color:#f0e6d8;font:15px/1.5 ui-sans-serif,system-ui;display:grid;place-items:center;height:100vh"><div style="max-width:36rem;padding:2rem"><h1 style="font-size:1.1rem;font-weight:600">${esc(title)}</h1><p style="color:#b9a894;white-space:pre-wrap">${esc(body)}</p></div></body>`
    main.webContents.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html))
  }

  main.webContents.setWindowOpenHandler(({ url }) => {
    ctx.electron.shell.openExternal(url)
    return { action: 'deny' }
  })
  main.webContents.on('will-navigate', (e, url) => {
    let host = ''
    try {
      host = new URL(url).hostname
    } catch {
      e.preventDefault()
      return
    }
    if (host !== '127.0.0.1' && host !== 'localhost') {
      e.preventDefault()
      ctx.electron.shell.openExternal(url)
    }
  })

  ctx.provide('layout', { send, loadMain, showMessage, setSideWidth, setRailWidth, chrome, main, side, rail })
  return () => {
    ipcMain.off('shack:hello', onHello)
    win.off('resize', place)
    if (!win.isDestroyed()) {
      win.contentView.removeChildView(chrome)
      win.contentView.removeChildView(rail)
      win.contentView.removeChildView(main)
      win.contentView.removeChildView(side)
    }
  }
}

function esc(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}
