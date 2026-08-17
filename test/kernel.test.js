import assert from 'node:assert/strict'
import test from 'node:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Context } from '../src/kernel.js'
import { normalize, resolvePlugin } from '../src/load.js'
import { apply, resolveRuntime } from '../plugins/harness.js'

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)))

test('inject waits until the service exists', async () => {
  const ctx = new Context()
  let ran = false
  await ctx.plugin({
    name: 'b',
    inject: ['a'],
    apply() {
      ran = true
      assert.equal(ctx.get('a'), 1)
    },
  })
  assert.equal(ran, false)
  ctx.provide('a', 1)
  await ctx.idle()
  assert.equal(ran, true)
  assert.equal(ctx.plugins[0].status, 'mounted')
})

test('dispose runs plugin disposers in reverse', async () => {
  const ctx = new Context()
  const order = []
  await ctx.plugin({
    name: 'one',
    apply() {
      return () => order.push('one')
    },
  })
  await ctx.plugin({
    name: 'two',
    apply() {
      return () => order.push('two')
    },
  })
  await ctx.dispose()
  assert.deepEqual(order, ['two', 'one'])
})

test('composition ids resolve to plugins/*.js', () => {
  assert.ok(resolvePlugin(root, 'window').endsWith(`${path.sep}plugins${path.sep}window.js`))
  const spec = JSON.parse(fs.readFileSync(path.join(root, 'deepshack.json'), 'utf8'))
  for (const row of spec.plugins) {
    const id = typeof row === 'string' ? row : row.id
    assert.ok(fs.existsSync(resolvePlugin(root, id)), id)
  }
  const mod = { name: 'x', inject: ['window'], apply() {} }
  const n = normalize(mod, 'x')
  assert.equal(n.name, 'x')
  assert.deepEqual(n.inject, ['window'])
  assert.equal(typeof n.apply, 'function')
})

test('harness apply provides even if dsh is missing', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'shack-'))
  const ctx = new Context()
  ctx.provide('root', tmp)
  ctx.provide('electron', { app: { getPath: () => tmp, isPackaged: false, getAppPath: () => tmp } })
  ctx.provide('tray', { add() { return () => {} } })
  const stop = apply(ctx, {})
  assert.ok(ctx.get('harness'))
  assert.match(ctx.harness.error, /dsh not found/)
  stop()
})

test('dsh-app-boot peers exist on disk for afterPack', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'node_modules/@deepseek-ai/dsh-app-boot/package.json'), 'utf8'))
  for (const name of Object.keys(pkg.peerDependencies ?? {})) {
    assert.ok(fs.existsSync(path.join(root, 'node_modules', ...name.split('/'))), name)
  }
})

test('unpackaged runtime points at local dsh', () => {
  const r = resolveRuntime(
    { root, electron: { app: { isPackaged: false, getAppPath: () => root } } },
    { host: '127.0.0.1', port: 0 },
  )
  assert.equal(r.error, undefined)
  assert.equal(r.cmd, process.execPath)
  assert.ok(r.args[0].endsWith(`${path.sep}dsh${path.sep}lib${path.sep}bin.js`))
  assert.deepEqual(r.args.slice(1), ['web', '--host', '127.0.0.1', '--port', '0'])
})
