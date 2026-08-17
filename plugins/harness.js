import { spawn, execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

export const name = 'harness'
export const inject = ['electron', 'tray', 'root']

export function apply(ctx, config) {
  const api = { url: null, error: null, restart }
  ctx.provide('harness', api)
  const home = path.join(ctx.electron.app.getPath('userData'), 'dsh')
  fs.mkdirSync(home, { recursive: true })

  let child = null
  let owned = false
  let gen = 0
  const change = () => ctx.emit('harness/change', api)

  function stop() {
    if (!owned || !child) return
    const c = child
    child = null
    owned = false
    c.kill('SIGTERM')
    setTimeout(() => {
      try {
        c.kill('SIGKILL')
      } catch {}
    }, 2000)
  }

  async function start() {
    const my = ++gen
    stop()
    api.url = null
    api.error = null
    change()
    const host = config.host ?? '127.0.0.1'
    const probePort = config.port && config.port !== 0 ? config.port : 3080
    const probeUrl = `http://${host}:${probePort}`
    if (await live(probeUrl)) {
      if (my !== gen) return
      api.url = probeUrl
      change()
      return
    }
    const node = systemNode()
    if (!node) {
      api.error = 'System Node.js not found. DeepShack runs dsh as a child, not inside Electron.'
      change()
      return
    }
    const { cmd, args, cwd } = resolveDsh(node, ctx.root, config)
    const env = { ...process.env, DSH_HOME: home }
    for (const key of Object.keys(env)) {
      if (key.startsWith('ELECTRON')) delete env[key]
    }
    env.PATH = [path.dirname(node), env.PATH].filter(Boolean).join(path.delimiter)
    env.npm_config_yes = 'true'
    owned = true
    child = spawn(cmd, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] })
    const onData = (buf) => {
      if (my !== gen) return
      const text = String(buf)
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
      api.error = `dsh exited ${code ?? 'null'} before printing a URL`
      change()
    })
  }

  function restart() {
    start()
  }

  ctx.effect(() => ctx.tray.add({ label: 'Restart Harness', click: restart }))
  start()
  return stop
}

function systemNode() {
  if (!process.versions.electron) return process.execPath
  const found = []
  const cmd = process.platform === 'win32' ? 'where' : 'which'
  try {
    found.push(execFileSync(cmd, ['node'], { encoding: 'utf8' }).split(/\r?\n/)[0].trim())
  } catch {}
  if (process.platform === 'darwin') {
    try {
      found.push(
        execFileSync('/bin/zsh', ['-lic', 'command -v node'], { encoding: 'utf8', timeout: 4000 })
          .trim()
          .split(/\r?\n/)
          .at(-1),
      )
    } catch {}
  }
  found.push('/opt/homebrew/bin/node', '/usr/local/bin/node')
  return found.find((p) => p && fs.existsSync(p)) ?? null
}

function resolveDsh(node, root, config) {
  const profile = config.profile ?? 'web'
  const host = config.host ?? '127.0.0.1'
  const port = String(config.port ?? 0)
  const args =
    profile && profile !== 'web'
      ? ['--profile', profile, '--host', host, '--port', port]
      : ['web', '--host', host, '--port', port]
  const local = path.join(root, 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js')
  if (fs.existsSync(local)) return { cmd: node, args: [local, ...args], cwd: root }
  const onPath = whichBin('dsh')
  if (onPath) return { cmd: onPath, args, cwd: root }
  const npx = path.join(path.dirname(node), process.platform === 'win32' ? 'npx.cmd' : 'npx')
  return { cmd: npx, args: ['--yes', '--prefer-offline', '@deepseek-ai/dsh', ...args], cwd: root }
}

function whichBin(bin) {
  try {
    return execFileSync(process.platform === 'win32' ? 'where' : 'which', [bin], { encoding: 'utf8' })
      .split(/\r?\n/)[0]
      .trim()
  } catch {
    return null
  }
}

async function live(url) {
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(800) })
    return r.ok
  } catch {
    return false
  }
}
