import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { resolveNode } from './harness.js'

export const name = 'oauth'
export const inject = ['electron', 'root']

const GROK_CRED = 'GROK_RELAY_API_KEY'
const LMSTUDIO_CRED = 'LMSTUDIO_API_KEY'
const ARK_CRED = 'ARK_API_KEY'
const DEFAULT_LMSTUDIO = 'http://127.0.0.1:1240/v1'
const ARK_BASE = 'https://ark.cn-beijing.volces.com/api/coding/v3'
const ARK_MODELS = [
  ['ark-code-latest', 'ark-code-latest'],
  ['deepseek-v4-flash-ga-260731', 'DeepSeek V4 Flash'],
  ['deepseek-v4-pro-ga-260813', 'DeepSeek V4 Pro'],
  ['glm-5-2-260617', 'GLM 5.2'],
  ['glm-5.3', 'GLM 5.3'],
]

export const RELAYS = [
  {
    id: 'grok',
    label: 'SuperGrok Heavy',
    script: 'grok-relay.mjs',
    extraArgs: [],
    port: 8787,
    stateFile: 'grok-relay-state.json',
    dummyCred: GROK_CRED,
  },
]

const OWNED_CREDS = new Set(['GROK_RELAY_API_KEY', 'OPENAI_CODEX_OAUTH', 'ANTHROPIC_OAUTH_TOKEN'])

export async function apply(ctx, config) {
  const userData = ctx.electron.app.getPath('userData')
  const home = path.join(userData, 'dsh')
  const host = config.host ?? '127.0.0.1'
  const grokPort = String(config.port ?? 8787)
  const cliHome = config.cliHome ?? path.join(os.homedir(), '.dsh')
  const hermesEnv = config.hermesEnv ?? path.join(os.homedir(), '.hermes', '.env')
  const lmstudioURL = config.lmstudio === undefined ? DEFAULT_LMSTUDIO : config.lmstudio
  fs.mkdirSync(home, { recursive: true })
  const credFile = path.join(home, '.credentials.yaml')
  let models = lmstudioURL ? await listLmstudioModels(lmstudioURL) : []
  if (!models.length && config.lmstudioProbe) models = await listLmstudioModels(config.lmstudioProbe)
  seedFromCli(home, cliHome, `http://${host}:${grokPort}/v1`, lmstudioURL, models)
  writeIfChanged(credFile, (text) => {
    const grok = ensureGrokCredential(text)
    const ark = ensureArkCredential(grok.text, readArkApiKey(process.env, readText(hermesEnv)))
    if (!lmstudioURL) return { text: ark.text, changed: grok.changed || ark.changed }
    const local = ensureLmstudioCredential(ark.text)
    return { text: local.text, changed: grok.changed || ark.changed || local.changed }
  }, 0o600)

  const relays = {}
  const stops = []
  for (const spec of RELAYS) {
    const api = mountRelay(ctx, spec, {
      userData,
      home,
      host,
      grokPort,
      credFile,
    })
    relays[spec.id] = api
    stops.push(api.dispose)
  }
  ctx.provide('oauth', relays)
  ctx.provide('grok', relays.grok)

  const { ipcMain } = ctx.electron
  const onOauth = (e, id) => {
    const chrome = ctx.get('layout')?.chrome
    if (chrome && e.sender !== chrome.webContents) return
    const api = relays[id]
    if (!api) return
    if (api.authed) api.logout()
    else api.login()
  }
  ipcMain.on('shack:oauth', onOauth)
  return () => {
    ipcMain.off('shack:oauth', onOauth)
    while (stops.length) stops.pop()()
  }
}

function mountRelay(ctx, spec, paths) {
  const api = { id: spec.id, label: spec.label, url: null, error: null, authed: false, login: () => {}, logout: () => {}, dispose: () => {} }
  const statePath = path.join(paths.userData, spec.stateFile)
  let child = null
  let loginChild = null
  let gen = 0
  let loginGen = 0

  const change = () => {
    api.authed = hasToken(statePath)
    ctx.emit('oauth/change', { id: spec.id, authed: api.authed, error: api.error })
  }

  function stopChild(holder) {
    const c = holder.current
    holder.current = null
    if (!c) return
    c.kill('SIGTERM')
    setTimeout(() => {
      try {
        c.kill('SIGKILL')
      } catch {}
    }, 2000)
  }

  const serveHolder = { get current() { return child }, set current(v) { child = v } }
  const loginHolder = { get current() { return loginChild }, set current(v) { loginChild = v } }

  function start() {
    const my = ++gen
    stopChild(serveHolder)
    api.url = null
    api.error = null
    const resolved = resolveRelay(ctx, spec)
    if (resolved.error) {
      api.error = resolved.error
      change()
      return
    }
    child = spawn(resolved.cmd, resolved.args, {
      cwd: resolved.cwd,
      env: relayEnv(spec, paths, statePath),
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    api.url = spec.port ? `http://${paths.host}:${spec.port}` : 'credentials'
    api.error = null
    change()
    let log = ''
    const onData = (buf) => {
      if (my !== gen) return
      const text = String(buf)
      log = (log + text).slice(-4000)
      process.stdout.write(text)
    }
    child.stdout.on('data', onData)
    child.stderr.on('data', onData)
    child.on('error', (err) => {
      if (my !== gen) return
      api.url = null
      api.error = err.message
      change()
    })
    child.on('exit', (code) => {
      if (my !== gen) return
      api.url = null
      api.error = `${spec.id} exited ${code ?? 'null'}` + (log.trim() ? `\n${log.trim()}` : '')
      change()
    })
  }

  function login() {
    const my = ++loginGen
    stopChild(loginHolder)
    const resolved = resolveRelay(ctx, spec)
    if (resolved.error) {
      api.error = resolved.error
      change()
      return
    }
    let opened = false
    let askedPaste = false
    loginChild = spawn(resolved.cmd, [...resolved.args, 'login'], {
      cwd: resolved.cwd,
      env: relayEnv(spec, paths, statePath),
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    const onData = (chunk) => {
      if (my !== loginGen) return
      const text = String(chunk)
      process.stdout.write(text)
      const prompt = parseLoginPrompt(text, onData.buf)
      onData.buf = prompt.buf
      if (prompt.url && !opened) {
        opened = true
        ctx.electron.shell.openExternal(prompt.url)
        notify(
          ctx,
          spec.label,
          prompt.code ? `Enter code ${prompt.code} on the login page` : 'Approve the login in your browser',
        )
        if (prompt.code && ctx.electron.dialog) {
          ctx.electron.dialog.showMessageBox(ctx.get('window') ?? undefined, {
            type: 'info',
            title: spec.label,
            message: 'Enter this code on the login page',
            detail: prompt.code,
          })
        }
      }
      if (prompt.paste && !askedPaste && ctx.electron.dialog) {
        askedPaste = true
        askPaste(ctx, spec.label).then((line) => {
          if (my !== loginGen || !loginChild) return
          if (line) loginChild.stdin.write(line + '\n')
          else loginChild.kill('SIGTERM')
        })
      }
      if (prompt.ok) {
        api.error = null
        change()
        notify(ctx, spec.label, 'Signed in. Pick a model in Settings → Models.')
      }
    }
    onData.buf = ''
    loginChild.stdout.on('data', onData)
    loginChild.stderr.on('data', onData)
    loginChild.on('error', (err) => {
      if (my !== loginGen) return
      api.error = err.message
      change()
    })
    loginChild.on('exit', (code) => {
      if (my !== loginGen) return
      loginChild = null
      if (!hasToken(statePath) && code) {
        api.error = `${spec.label} login exited ${code}`
        change()
      } else change()
    })
  }

  function logout() {
    stopChild(loginHolder)
    try {
      fs.rmSync(statePath)
    } catch {}
    if (spec.credKey) writeIfChanged(paths.credFile, (text) => stripCredential(text, spec.credKey), 0o600)
    api.error = null
    start()
  }

  api.login = login
  api.logout = logout
  api.dispose = () => {
    stopChild(loginHolder)
    stopChild(serveHolder)
  }
  start()
  return api
}

export function resolveRelay(ctx, spec) {
  const node = resolveNode(ctx)
  if (node.error) return node
  const root =
    typeof ctx.electron?.app?.getAppPath === 'function' ? ctx.electron.app.getAppPath() : ctx.root
  const script = spec?.script ?? 'grok-relay.mjs'
  const extraArgs = spec?.extraArgs ?? []
  const entry = path.join(root, script)
  if (!fs.existsSync(entry)) return { error: `${script} not found. Rebuild with npm run dist.` }
  return { cmd: node.node, entry, args: [entry, ...extraArgs], cwd: root }
}

export function parseLoginPrompt(chunk, prev = '') {
  const buf = (prev + chunk).slice(-8000)
  return {
    buf,
    url: buf.match(/Open:\s+(\S+)/)?.[1] ?? null,
    code: buf.match(/Code:\s+(\S+)/)?.[1] ?? null,
    paste: /Paste:/.test(buf),
    ok: /Login OK/.test(buf),
  }
}

const GROK_EFFORTS_45 = `          reasoningEfforts:
            low: low
            medium: medium
            high: high
`
const GROK_EFFORTS_46 = `${GROK_EFFORTS_45}            xhigh: xhigh
`

export function ensureOauthSettings(text, grokBaseURL) {
  // ponytail: string-insert YAML. Ceiling: llm-pi-ai without a `providers:` map. Upgrade: parse with yaml.
  const blocks = [
    {
      id: 'grok',
      present: text.includes(grokBaseURL) || /(^|\n) {4}grok:/.test(text),
      yaml: `    grok:
      displayName: SuperGrok Heavy
      api: openai-completions
      baseURL: ${grokBaseURL}
      apiKeyEnv: ${GROK_CRED}
      compat:
        supportsReasoningEffort: true
      models:
        - id: grok-4.5
          name: Grok 4.5
${GROK_EFFORTS_45}        - id: grok-4.3
          name: Grok 4.3
        - id: grok-4.6
          name: Grok 4.6
${GROK_EFFORTS_46}        - id: grok-build-0.1
          name: Grok Build 0.1
`,
    },
    {
      id: 'opencode-go',
      present: /(^|\n) {4}opencode-go:/.test(text),
      yaml: `    opencode-go:
      apiKeyEnv: OPENCODE_GO_API_KEY
`,
    },
  ]
  const missing = blocks.filter((b) => !b.present)
  let next = text
  let changed = false
  if (missing.length > 0) {
    const yaml = missing.map((b) => b.yaml).join('')
    if (/(^|\n)llm-pi-ai:\n  providers:\n/.test(next)) {
      next = next.replace(/(^|\n)(llm-pi-ai:\n  providers:\n)/, `$1$2${yaml}`)
      changed = true
    } else if (!/(^|\n)llm-pi-ai:/.test(next)) {
      const prefix = next === '' || next.endsWith('\n') ? next : next + '\n'
      next = `${prefix}llm-pi-ai:\n  providers:\n${yaml}`
      changed = true
    }
  }
  const patched = patchGrokReasoning(next)
  return { text: patched.text, changed: changed || patched.changed }
}

function patchGrokReasoning(text) {
  let next = text
  let changed = false
  const credModels = `      apiKeyEnv: ${GROK_CRED}\n      models:\n`
  const credCompat = `      apiKeyEnv: ${GROK_CRED}\n      compat:\n        supportsReasoningEffort: true\n      models:\n`
  if (next.includes(credModels)) {
    next = next.replace(credModels, credCompat)
    changed = true
  }
  for (const [id, name, yaml] of [
    ['grok-4.5', 'Grok 4.5', GROK_EFFORTS_45],
    ['grok-4.6', 'Grok 4.6', GROK_EFFORTS_46],
  ]) {
    const needle = `        - id: ${id}\n          name: ${name}\n`
    if (!next.includes(needle) || next.includes(`${needle}${yaml}`)) continue
    next = next.replace(needle, `${needle}${yaml}`)
    changed = true
  }
  return { text: next, changed }
}

export function ensureGrokSettings(text, baseURL) {
  return ensureOauthSettings(text, baseURL)
}

export function ensureGrokCredential(text) {
  if (new RegExp(`(^|\\n)${GROK_CRED}:`).test(text)) return { text, changed: false }
  const line = `${GROK_CRED}: grok-relay\n`
  const prefix = text === '' || text.endsWith('\n') ? text : text + '\n'
  return { text: prefix + line, changed: true }
}

export function ensureLmstudioCredential(text) {
  if (new RegExp(`(^|\\n)${LMSTUDIO_CRED}:`).test(text)) return { text, changed: false }
  const line = `${LMSTUDIO_CRED}: lmstudio\n`
  const prefix = text === '' || text.endsWith('\n') ? text : text + '\n'
  return { text: prefix + line, changed: true }
}

export function readArkApiKey(env = process.env, hermesEnvText = '') {
  const fromEnv = String(env?.ARK_API_KEY ?? '').trim()
  if (fromEnv) return fromEnv
  const m = String(hermesEnvText).match(/^ARK_API_KEY=(.*)$/m)
  return m ? m[1].trim().replace(/^['"]|['"]$/g, '') : ''
}

export function ensureArkCredential(text, key) {
  if (new RegExp(`(^|\\n)${ARK_CRED}:`).test(text) || !key) return { text, changed: false }
  const line = `${ARK_CRED}: ${key}\n`
  const prefix = text === '' || text.endsWith('\n') ? text : text + '\n'
  return { text: prefix + line, changed: true }
}

export function arkBlock() {
  const rows = ARK_MODELS.map(([id, name]) => `        - id: ${id}\n          name: ${name}\n`).join('')
  return `    ark:
      displayName: Ark Coding Plan
      api: openai-completions
      baseURL: ${ARK_BASE}
      apiKeyEnv: ${ARK_CRED}
      models:
${rows}`
}

export function ensureArkSettings(text) {
  if (/(^|\n) {4}ark:/.test(text)) return { text, changed: false }
  const block = arkBlock()
  if (/(^|\n)llm-pi-ai:\n  providers:\n/.test(text)) {
    return { text: text.replace(/(^|\n)(llm-pi-ai:\n  providers:\n)/, `$1$2${block}`), changed: true }
  }
  if (!/(^|\n)llm-pi-ai:/.test(text)) {
    const prefix = text === '' || text.endsWith('\n') ? text : text + '\n'
    return { text: `${prefix}llm-pi-ai:\n  providers:\n${block}`, changed: true }
  }
  return { text, changed: false }
}

function yamlScalar(s) {
  const t = String(s)
  return /[:#\n'"\\]|^\s|\s$/.test(t) ? JSON.stringify(t) : t
}

export function lmstudioBlock(baseURL, models) {
  const list = models?.length ? models : [{ id: 'current', name: 'LM Studio (loaded)' }]
  const rows = list
    .map((m) => `        - id: ${yamlScalar(m.id)}\n          name: ${yamlScalar(m.name ?? m.id)}\n`)
    .join('')
  return `    lmstudio:
      displayName: LM Studio
      api: openai-completions
      baseURL: ${baseURL}
      apiKeyEnv: ${LMSTUDIO_CRED}
      models:
${rows}`
}

export function ensureLmstudioSettings(text, baseURL, models) {
  if (!baseURL) return { text, changed: false }
  if (/(^|\n) {4}lmstudio:/.test(text) && !models?.length) {
    const next = text.replace(/( {4}lmstudio:\n(?: {6}.*\n)*? {6}baseURL: )\S+/, `$1${baseURL}`)
    return { text: next, changed: next !== text }
  }
  const block = lmstudioBlock(baseURL, models)
  if (/(^|\n) {4}lmstudio:/.test(text)) {
    const next = text.replace(/ {4}lmstudio:\n(?: {5,}.*\n|\n)*/u, block)
    return { text: next, changed: next !== text }
  }
  if (/(^|\n)llm-pi-ai:\n  providers:\n/.test(text)) {
    return { text: text.replace(/(^|\n)(llm-pi-ai:\n  providers:\n)/, `$1$2${block}`), changed: true }
  }
  if (!/(^|\n)llm-pi-ai:/.test(text)) {
    const prefix = text === '' || text.endsWith('\n') ? text : text + '\n'
    return { text: `${prefix}llm-pi-ai:\n  providers:\n${block}`, changed: true }
  }
  return { text, changed: false }
}

export function parseLmstudioModels(body) {
  const rows = Array.isArray(body?.data) ? body.data : []
  return rows
    .map((m) => ({ id: String(m?.id ?? ''), name: String(m?.id ?? '').split('/').pop() }))
    .filter((m) => m.id && !/^text-embedding/i.test(m.id))
}

export async function listLmstudioModels(baseURL) {
  try {
    const res = await fetch(`${String(baseURL).replace(/\/$/, '')}/models`, {
      signal: AbortSignal.timeout(2000),
    })
    if (!res.ok) return []
    return parseLmstudioModels(await res.json())
  } catch {
    return []
  }
}

// ponytail: single-line KEY: value. Upgrade: parse with yaml if a value wraps.
export function stripCredential(text, key) {
  if (!key) return { text, changed: false }
  const re = new RegExp(`^${key}:.*(?:\\r?\\n)?`, 'm')
  if (!re.test(text)) return { text, changed: false }
  return { text: text.replace(re, ''), changed: true }
}

export function importCliCredentials(flowText, cliText) {
  let next = flowText
  let changed = false
  for (const m of String(cliText ?? '').matchAll(/^([A-Z][A-Z0-9_]*):[ \t]*(.*)$/gm)) {
    const [, key, value] = m
    if (OWNED_CREDS.has(key) || new RegExp(`(^|\\n)${key}:`).test(next)) continue
    const prefix = next === '' || next.endsWith('\n') ? next : next + '\n'
    next = `${prefix}${key}: ${value}\n`
    changed = true
  }
  return { text: next, changed }
}

export function importCliSettings(flowText, cliText) {
  if (!cliText || /(^|\n)agent-default-model:/.test(flowText)) return { text: flowText, changed: false }
  const m = cliText.match(/(?:^|\n)(agent-default-model:\n(?:  .+\n*)+)/)
  if (!m) return { text: flowText, changed: false }
  const prefix = flowText === '' || flowText.endsWith('\n') ? flowText : flowText + '\n'
  return { text: prefix + m[1].replace(/\n*$/, '\n'), changed: true }
}

function composeSettings(text, grokBaseURL, lmstudioURL, models) {
  const oauth = ensureOauthSettings(text, grokBaseURL)
  const ark = ensureArkSettings(oauth.text)
  const local = ensureLmstudioSettings(ark.text, lmstudioURL, models)
  return { text: local.text, changed: oauth.changed || ark.changed || local.changed }
}

function readText(file) {
  try {
    return fs.readFileSync(file, 'utf8')
  } catch {
    return ''
  }
}

function seedFromCli(home, cliHome, grokBaseURL, lmstudioURL, models) {
  const settingsFile = path.join(home, 'settings.yaml')
  if (!cliHome || path.resolve(cliHome) === path.resolve(home)) {
    writeIfChanged(settingsFile, (text) => composeSettings(text, grokBaseURL, lmstudioURL, models))
    return
  }
  let cliCred = ''
  let cliSettings = ''
  try {
    cliCred = fs.readFileSync(path.join(cliHome, '.credentials.yaml'), 'utf8')
  } catch {}
  try {
    cliSettings = fs.readFileSync(path.join(cliHome, 'settings.yaml'), 'utf8')
  } catch {}
  writeIfChanged(path.join(home, '.credentials.yaml'), (text) => importCliCredentials(text, cliCred), 0o600)
  writeIfChanged(settingsFile, (text) => {
    const imported = importCliSettings(text, cliSettings)
    const composed = composeSettings(imported.text, grokBaseURL, lmstudioURL, models)
    return { text: composed.text, changed: imported.changed || composed.changed }
  })
}

function writeIfChanged(file, fn, mode) {
  let current = ''
  try {
    current = fs.readFileSync(file, 'utf8')
  } catch {
    /* missing */
  }
  const { text, changed } = fn(current)
  if (!changed) {
    if (mode !== undefined && fs.existsSync(file)) fs.chmodSync(file, mode)
    return
  }
  fs.writeFileSync(file, text, mode !== undefined ? { mode } : undefined)
  if (mode !== undefined) {
    try {
      fs.chmodSync(file, mode)
    } catch {}
  }
}

function hasToken(statePath) {
  try {
    const s = JSON.parse(fs.readFileSync(statePath, 'utf8'))
    return typeof s.accessToken === 'string'
  } catch {
    return false
  }
}

function relayEnv(spec, paths, statePath) {
  const env = { ...process.env }
  for (const key of Object.keys(env)) {
    if (key.startsWith('ELECTRON')) delete env[key]
  }
  if (spec.id === 'grok') {
    env.GROK_RELAY_STATE = statePath
    env.GROK_RELAY_HOST = paths.host
    env.GROK_RELAY_PORT = paths.grokPort
  } else {
    env.OAUTH_RELAY_STATE = statePath
    env.OAUTH_RELAY_CREDENTIALS = paths.credFile
    env.OAUTH_RELAY_CRED_KEY = spec.credKey
  }
  return env
}

function notify(ctx, title, body) {
  const Notification = ctx.electron.Notification
  if (!Notification?.isSupported?.()) return
  try {
    new Notification({ title, body }).show()
  } catch {}
}

async function askPaste(ctx, title) {
  try {
    const win = ctx.get('window')
    const result = await ctx.electron.dialog.showMessageBox(win ?? undefined, {
      type: 'info',
      title,
      message: 'Copy the code from the browser, then click OK.',
      buttons: ['Cancel', 'I copied the code'],
      defaultId: 1,
      cancelId: 0,
    })
    if (result.response !== 1) return ''
    return ctx.electron.clipboard?.readText?.() ?? ''
  } catch {
    return ''
  }
}
