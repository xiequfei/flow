import assert from 'node:assert/strict'
import test from 'node:test'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Context } from '../src/kernel.js'
import { normalize, resolvePlugin } from '../src/load.js'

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
