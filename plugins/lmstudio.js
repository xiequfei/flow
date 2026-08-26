import net from 'node:net'
import os from 'node:os'

export const name = 'lmstudio'
export const inject = ['electron']

export function lanIPv4() {
  for (const addrs of Object.values(os.networkInterfaces())) {
    for (const a of addrs ?? []) {
      if ((a.family === 'IPv4' || a.family === 4) && !a.internal) return a.address
    }
  }
  return '127.0.0.1'
}

export function parseUpstream(spec) {
  const raw = String(spec ?? '192.168.86.114:1234')
  const stripped = raw.replace(/^https?:\/\//, '').replace(/\/.*$/, '')
  const [host, port] = stripped.split(':')
  return { host: host || '127.0.0.1', port: Number(port) || 1234 }
}

export function pipeSockets(a, b) {
  a.pipe(b)
  b.pipe(a)
  const done = () => {
    a.destroy()
    b.destroy()
  }
  a.on('error', done)
  b.on('error', done)
  a.on('close', done)
  b.on('close', done)
}

export function createBridge(config = {}) {
  const localPort = Number(config.localPort ?? 1240)
  const controlPort = Number(config.controlPort ?? 1241)
  const controlHost = config.controlHost ?? '0.0.0.0'
  const upstream = parseUpstream(config.upstream)
  const waiting = []
  const api = {
    peers: 0,
    lan: lanIPv4(),
    localPort,
    controlPort,
    upstream: `${upstream.host}:${upstream.port}`,
  }
  const change = () => config.onChange?.(api)

  const control = net.createServer((sock) => {
    sock.setKeepAlive(true, 15_000)
    waiting.push(sock)
    api.peers = waiting.length
    change()
    const drop = () => {
      const i = waiting.indexOf(sock)
      if (i >= 0) waiting.splice(i, 1)
      api.peers = waiting.length
      change()
    }
    sock.on('close', drop)
    sock.on('error', () => sock.destroy())
  })

  const local = net.createServer((sock) => {
    const peer = waiting.shift()
    if (peer) {
      api.peers = waiting.length
      change()
      pipeSockets(sock, peer)
      return
    }
    const up = net.connect(upstream.port, upstream.host, () => pipeSockets(sock, up))
    up.on('error', () => {
      const msg = `LM Studio unreachable. On the Linux box: node lmstudio-bridge.mjs ${api.lan}`
      sock.end(
        `HTTP/1.1 502 Bad Gateway\r\nContent-Type: application/json\r\nConnection: close\r\n\r\n${JSON.stringify({ error: { message: msg } })}\n`,
      )
    })
  })

  return {
    api,
    listen() {
      return Promise.all([
        new Promise((resolve, reject) => local.listen(localPort, '127.0.0.1', resolve).on('error', reject)),
        new Promise((resolve, reject) => control.listen(controlPort, controlHost, resolve).on('error', reject)),
      ])
    },
    close() {
      for (const s of waiting) s.destroy()
      waiting.length = 0
      local.close()
      control.close()
    },
  }
}

export async function apply(ctx, config) {
  const bridge = createBridge({
    ...config,
    onChange: (api) => {
      Object.assign(ctx.get('lmstudio') ?? api, api)
      ctx.emit('lmstudio/change', api)
    },
  })
  ctx.provide('lmstudio', bridge.api)
  await bridge.listen()
  ctx.emit('lmstudio/change', bridge.api)
  return () => bridge.close()
}
