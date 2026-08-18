import { spawn } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Context } from './kernel.js'
import { boot } from './load.js'

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)))
const electron = createRequire(import.meta.url)('electron')

if (typeof electron === 'string') {
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  const child = spawn(electron, ['.'], { cwd: root, stdio: 'inherit', env })
  child.on('exit', (code, signal) => {
    if (signal) process.kill(process.pid, signal)
    else process.exit(code ?? 0)
  })
} else {
  const { app } = electron
  app.setName('Flow')
  const prev = path.join(app.getPath('appData'), 'deepshack')
  const dest = app.getPath('userData')
  if (prev !== dest && fs.existsSync(prev) && !fs.existsSync(dest)) fs.renameSync(prev, dest)
  const start = async () => {
    const ctx = new Context()
    ctx.provide('root', app.getAppPath())
    try {
      await boot(ctx, path.join(app.getAppPath(), 'flow.json'))
      console.log(
        'Flow',
        ctx.plugins.map((p) => `${p.name}:${p.status}`).join(' '),
      )
      for (const p of ctx.plugins) {
        if (p.error) console.error(p.name, p.error)
      }
    } catch (err) {
      console.error(err)
      app.quit()
    }
  }
  if (app.isReady()) await start()
  else app.whenReady().then(start)
}
