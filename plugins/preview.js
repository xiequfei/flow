import fs from 'node:fs'
import path from 'node:path'

const OPEN = 380
const SHUT = 28
const MAX = 1_000_000 // ponytail: 1MB cap, stream if we preview logs
const OK = new Set(['.txt', '.md', '.markdown'])

export const name = 'preview'
export const inject = ['electron', 'window', 'layout', 'root']

export function allowed(file) {
  return OK.has(path.extname(file).toLowerCase())
}

export function render(text, ext) {
  const s = esc(String(text ?? ''))
  return ext.toLowerCase() === '.txt' ? `<pre>${s}</pre>` : md(s)
}

export function apply(ctx) {
  const { ipcMain, dialog } = ctx.electron
  ctx.layout.side.webContents.loadFile(path.join(ctx.root, 'plugins', 'preview.html'))

  let open = true
  let last = { open, name: 'Preview', html: '', error: null }
  const send = (doc = last) => {
    last = { ...doc, open }
    if (ctx.layout.side.webContents.isDestroyed()) return
    try {
      ctx.layout.side.webContents.send('shack:preview', last)
    } catch {}
  }
  const place = () => ctx.layout.setSideWidth(open ? OPEN : SHUT)
  place()

  let watcher = null
  const unwatch = () => {
    watcher?.close()
    watcher = null
  }
  const show = (file) => {
    try {
      const resolved = path.resolve(file)
      if (!allowed(resolved)) throw new Error('only .txt and .md')
      const st = fs.statSync(resolved)
      if (!st.isFile()) throw new Error('not a file')
      if (st.size > MAX) throw new Error('file too large (1MB)')
      const html = render(fs.readFileSync(resolved, 'utf8'), path.extname(resolved))
      unwatch()
      watcher = fs.watch(resolved, { persistent: false }, () => show(resolved))
      send({ open, name: path.basename(resolved), html, error: null, file: resolved })
    } catch (err) {
      send({ open, name: last.name, html: last.html, error: String(err.message ?? err) })
    }
  }

  const toggle = () => {
    open = !open
    place()
    send()
  }
  const pick = async () => {
    const r = await dialog.showOpenDialog(ctx.window, {
      properties: ['openFile'],
      filters: [{ name: 'Text', extensions: ['txt', 'md', 'markdown'] }],
    })
    if (!r.canceled && r.filePaths[0]) show(r.filePaths[0])
  }
  const fromChrome = (e) => e.sender === ctx.layout.chrome.webContents
  const fromSide = (e) => e.sender === ctx.layout.side.webContents
  const onToggle = (e) => {
    if (fromChrome(e) || fromSide(e)) toggle()
  }
  const onPath = (e, file) => {
    if (fromSide(e) && typeof file === 'string') show(file)
  }
  const onOpen = (e) => {
    if (fromSide(e)) pick()
  }
  const onHello = (e) => {
    if (fromSide(e)) send()
  }
  ipcMain.on('shack:side-toggle', onToggle)
  ipcMain.on('shack:preview-open', onOpen)
  ipcMain.on('shack:preview-path', onPath)
  ipcMain.on('shack:preview-hello', onHello)
  ctx.layout.side.webContents.once('did-finish-load', () => send())

  ctx.provide('preview', { toggle, show })
  return () => {
    unwatch()
    ipcMain.off('shack:side-toggle', onToggle)
    ipcMain.off('shack:preview-open', onOpen)
    ipcMain.off('shack:preview-path', onPath)
    ipcMain.off('shack:preview-hello', onHello)
    ctx.layout.setSideWidth(0)
  }
}

function esc(s) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

function md(s) {
  const blocks = []
  s = s.replace(/```(?:\w*)\n([\s\S]*?)```/g, (_, code) => {
    blocks.push(`<pre><code>${code}</code></pre>`)
    return `\0${blocks.length - 1}\0`
  })
  s = s
    .replace(/^###### (.*)$/gm, '<h6>$1</h6>')
    .replace(/^##### (.*)$/gm, '<h5>$1</h5>')
    .replace(/^#### (.*)$/gm, '<h4>$1</h4>')
    .replace(/^### (.*)$/gm, '<h3>$1</h3>')
    .replace(/^## (.*)$/gm, '<h2>$1</h2>')
    .replace(/^# (.*)$/gm, '<h1>$1</h1>')
    .replace(/^[-*] (.*)$/gm, '<li>$1</li>')
    .replace(/(?:<li>.*<\/li>\n?)+/g, (m) => `<ul>${m}</ul>`)
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\[(.+?)\]\((https?:[^)\s]+)\)/g, '<a href="$2">$1</a>')
    .replace(/^(?!<[hup]|<li|<pre)(.+)$/gm, '<p>$1</p>')
  return s.replace(/\0(\d+)\0/g, (_, i) => blocks[i])
}
