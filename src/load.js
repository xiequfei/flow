import { pathToFileURL } from 'node:url'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'

export function resolvePlugin(root, id) {
  if (id.startsWith('.') || path.isAbsolute(id)) {
    const abs = path.resolve(root, id)
    if (fs.existsSync(abs)) return abs
    throw new Error(`plugin not found: ${id}`)
  }
  for (const candidate of [
    path.join(root, 'plugins', `${id}.js`),
    path.join(root, 'plugins', id, 'index.js'),
  ]) {
    if (fs.existsSync(candidate)) return candidate
  }
  try {
    return createRequire(path.join(root, 'package.json')).resolve(id)
  } catch {
    throw new Error(`plugin not found: ${id}`)
  }
}

export function normalize(mod, id) {
  const p = mod.default ?? mod
  if (typeof p === 'function') {
    return { name: p.name || id, inject: p.inject ?? mod.inject ?? [], apply: p }
  }
  if (p && typeof p.apply === 'function') {
    return {
      name: p.name ?? id,
      inject: p.inject ?? [],
      apply: p.apply.bind(p),
    }
  }
  throw new Error(`plugin ${id} has no apply()`)
}

export async function boot(ctx, compositionPath) {
  const root = ctx.get('root')
  const spec = JSON.parse(fs.readFileSync(compositionPath, 'utf8'))
  ctx.provide('composition', spec)
  for (const row of spec.plugins ?? []) {
    const id = typeof row === 'string' ? row : row.id
    const config = typeof row === 'string' ? {} : (row.config ?? {})
    if (typeof row === 'object' && row.disabled) continue
    const file = resolvePlugin(root, id)
    const mod = await import(pathToFileURL(file).href)
    await ctx.plugin(normalize(mod, id), config)
  }
  await ctx.idle()
  ctx.emit('boot/ready')
}
