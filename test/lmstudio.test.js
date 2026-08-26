import assert from 'node:assert/strict'
import test from 'node:test'
import net from 'node:net'
import { createBridge, parseUpstream } from '../plugins/lmstudio.js'

test('parseUpstream reads host:port and http URLs', () => {
  assert.deepEqual(parseUpstream('192.168.86.114:1234'), { host: '192.168.86.114', port: 1234 })
  assert.deepEqual(parseUpstream('http://192.168.86.114:1234/v1'), { host: '192.168.86.114', port: 1234 })
})

test('createBridge splices a Linux peer to the local client', async () => {
  const echo = net.createServer((sock) => sock.pipe(sock))
  await new Promise((resolve) => echo.listen(0, '127.0.0.1', resolve))
  const echoPort = echo.address().port

  const tmp = net.createServer()
  await new Promise((resolve) => tmp.listen(0, '127.0.0.1', resolve))
  const localPort = tmp.address().port
  await new Promise((resolve) => tmp.close(resolve))

  const tmp2 = net.createServer()
  await new Promise((resolve) => tmp2.listen(0, '127.0.0.1', resolve))
  const controlPort = tmp2.address().port
  await new Promise((resolve) => tmp2.close(resolve))

  const bridge = createBridge({
    localPort,
    controlPort,
    controlHost: '127.0.0.1',
    upstream: `127.0.0.1:${echoPort}`,
  })
  await Promise.race([
    bridge.listen(),
    new Promise((_, reject) => setTimeout(() => reject(new Error('listen timeout')), 2000)),
  ])

  const peer = net.connect(controlPort, '127.0.0.1')
  peer.on('data', (buf) => peer.write(buf))
  await new Promise((resolve) => peer.once('connect', resolve))
  await new Promise((resolve) => setTimeout(resolve, 40))
  assert.equal(bridge.api.peers, 1)

  const client = net.connect(localPort, '127.0.0.1')
  const got = new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('timeout')), 2000)
    client.once('data', (buf) => {
      clearTimeout(t)
      resolve(String(buf))
    })
  })
  client.write('hello')
  assert.equal(await got, 'hello')
  client.end()
  peer.destroy()
  bridge.close()
  echo.close()
})

test('createBridge answers 502 when no peer and upstream is down', async () => {
  const tmp = net.createServer()
  await new Promise((resolve) => tmp.listen(0, '127.0.0.1', resolve))
  const localPort = tmp.address().port
  await new Promise((resolve) => tmp.close(resolve))
  const tmp2 = net.createServer()
  await new Promise((resolve) => tmp2.listen(0, '127.0.0.1', resolve))
  const controlPort = tmp2.address().port
  await new Promise((resolve) => tmp2.close(resolve))

  const bridge = createBridge({
    localPort,
    controlPort,
    controlHost: '127.0.0.1',
    upstream: '127.0.0.1:1',
  })
  await bridge.listen()
  const client = net.connect(localPort, '127.0.0.1')
  const body = await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('timeout')), 2000)
    const chunks = []
    client.on('data', (buf) => chunks.push(buf))
    client.on('end', () => {
      clearTimeout(t)
      resolve(Buffer.concat(chunks).toString())
    })
    client.on('error', reject)
  })
  assert.match(body, /502 Bad Gateway/)
  assert.match(body, /lmstudio-bridge\.mjs/)
  bridge.close()
})
