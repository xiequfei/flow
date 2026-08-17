import { spawn, execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

export const name = 'harness'
export const inject = ['electron', 'tray', 'root']

export function apply(ctx, config) {
  const api = { url: null, error: null }
  ctx.provide('harness', api)
  const home = path.join(ctx.electron.app.getPath('userData'), 'dsh')
  fs.mkdirSync(home, { recursive: true })

  let child = null
  let gen = 0
  const change = () => ctx.emit('harness/change', api)

  function stop() {
    if (!child) return
    const c = child
    child = null
    c.kill('SIGTERM')
    setTimeout(() => {
      try {
        c.kill('SIGKILL')
      } catch {}
    }, 2000)
  }

  function start() {
    const my = ++gen
    stop()
    api.url = null
    api.error = null
    change()
    const resolved = resolveRuntime(ctx, config)
    if (resolved.error) {
      api.error = resolved.error
      change()
      return
    }
    const env = { ...process.env, DSH_HOME: home }
    for (const key of Object.keys(env)) {
      if (key.startsWith('ELECTRON')) delete env[key]
    }
    env.PATH = [path.dirname(resolved.cmd), env.PATH].filter(Boolean).join(path.delimiter)
    child = spawn(resolved.cmd, resolved.args, { cwd: resolved.cwd, env, stdio: ['ignore', 'pipe', 'pipe'] })
    let log = ''
    const onData = (buf) => {
      if (my !== gen) return
      const text = String(buf)
      log = (log + text).slice(-4000)
      process.stdout.write(text)
      const m = text.match(/https?:\/\/(?:127\.0\.0\.1|localhost):\d+/)
      if (m && !api.url) {
        api.url = m[0]
        api.error = null
        change()
      }
    }
    child.stdout.on('data', onData)
    child.stderr.on('data', onData)
    child.on('error', (err) => {
      if (my !== gen) return
      api.error = err.message
      change()
    })
    child.on('exit', (code) => {
      if (my !== gen || api.url) return
      api.error = `dsh exited ${code ?? 'null'} before printing a URL` + (log.trim() ? `\n${log.trim()}` : '')
      change()
    })
  }

  ctx.effect(() => ctx.tray.add({ label: 'Restart Harness', click: start }))
  api.restart = start
  start()
  return stop
}

export function resolveNode(ctx) {
  const packaged = Boolean(ctx.electron?.app?.isPackaged)
  const node = packaged
    ? path.join(process.resourcesPath, 'runtime', process.platform === 'win32' ? 'node.exe' : 'node')
    : unpackagedNode()
  if (!node || !fs.existsSync(node)) {
    return { error: 'Node runtime not found. Packaged builds ship one; npm start needs Node on PATH.' }
  }
  if (packaged && fs.statSync(node).size < 1_000_000) {
    return { error: 'Bundled Node is a stub. Rebuild with npm run dist.' }
  }
  return { node }
}

export function resolveRuntime(ctx, config = {}) {
  const profile = config.profile ?? 'web'
  const host = config.host ?? '127.0.0.1'
  const port = String(config.port ?? 0)
  const args =
    profile && profile !== 'web'
      ? ['--profile', profile, '--host', host, '--port', port]
      : ['web', '--host', host, '--port', port]
  const root =
    typeof ctx.electron?.app?.getAppPath === 'function' ? ctx.electron.app.getAppPath() : ctx.root
  const node = resolveNode(ctx)
  if (node.error) return node
  const entry = path.join(root, 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js')
  if (!fs.existsSync(entry)) {
    return { error: 'Bundled dsh not found. Run npm install, then npm run dist.' }
  }
  return { cmd: node.node, args: [entry, ...args], cwd: root }
}

function unpackagedNode() {
  if (!process.versions.electron) return process.execPath
  try {
    const found = execFileSync(process.platform === 'win32' ? 'where' : 'which', ['node'], { encoding: 'utf8' })
      .split(/\r?\n/)[0]
      .trim()
    if (found && fs.existsSync(found)) return found
  } catch {}
  return ['/opt/homebrew/bin/node', '/usr/local/bin/node'].find((p) => fs.existsSync(p)) ?? null
}
