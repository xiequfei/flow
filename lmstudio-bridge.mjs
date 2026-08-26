#!/usr/bin/env node
/**
 * Run this on the Linux box that hosts LM Studio.
 * It dials out to Flow so the Mac never has to open the Wi-Fi hop.
 *
 *   node lmstudio-bridge.mjs 192.168.86.31
 */
import net from 'node:net'

const target = process.argv[2] ?? '192.168.86.31'
const [host, portRaw] = target.split(':')
const port = Number(portRaw ?? 1241)
const lms = Number(process.argv[3] ?? 1234)
const POOL = 4

function session() {
  const up = net.connect(port, host)
  up.setKeepAlive(true, 15_000)
  up.once('connect', () => console.error(`[lmstudio-bridge] waiting on ${host}:${port}`))
  up.once('data', (chunk) => {
    const down = net.connect(lms, '127.0.0.1')
    down.once('connect', () => {
      down.write(chunk)
      up.pipe(down)
      down.pipe(up)
    })
    down.on('error', (err) => {
      console.error(`[lmstudio-bridge] LM Studio :${lms} ${err.message}`)
      up.destroy()
    })
  })
  up.on('error', (err) => {
    console.error(`[lmstudio-bridge] Flow ${host}:${port} ${err.message}`)
    setTimeout(session, 1000)
  })
  up.on('close', () => setTimeout(session, 300))
}

for (let i = 0; i < POOL; i++) session()
