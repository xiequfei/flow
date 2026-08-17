import { chmodSync, copyFileSync, existsSync, mkdirSync, statSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)))
const destDir = path.join(root, 'build', 'runtime')
const dest = path.join(destDir, 'node')
const plat = process.platform === 'win32' ? 'win' : process.platform
const arch = process.arch === 'arm64' ? 'arm64' : 'x64'
const version = distVersion()
const name = `node-v${version}-${plat}-${arch}`
const cache = path.join(destDir, '.cache', `${name}.tar.gz`)
const url = `https://nodejs.org/dist/v${version}/${name}.tar.gz`

mkdirSync(path.dirname(cache), { recursive: true })
if (!standalone(dest)) {
  if (!standalone(cache)) execFileSync('curl', ['-fsSL', url, '-o', cache], { stdio: 'inherit' })
  execFileSync('tar', ['-xzf', cache, '-C', path.dirname(cache), `${name}/bin/node`])
  copyFileSync(path.join(path.dirname(cache), name, 'bin', 'node'), dest)
  chmodSync(dest, 0o755)
}
if (!standalone(dest)) throw new Error(`staged node is too small: ${dest}`)
execFileSync(dest, ['-v'], { stdio: 'inherit' })

function distVersion() {
  if (!process.versions.electron) return process.version.slice(1)
  const env = { ...process.env }
  for (const key of Object.keys(env)) {
    if (key.startsWith('ELECTRON')) delete env[key]
  }
  return execFileSync('node', ['-p', 'process.version.slice(1)'], { encoding: 'utf8', env }).trim()
}

function standalone(file) {
  try {
    return existsSync(file) && statSync(file).size > 1_000_000
  } catch {
    return false
  }
}
