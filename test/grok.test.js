import assert from 'node:assert/strict'
import test from 'node:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Context } from '../src/kernel.js'
import {
  apply,
  ensureArkCredential,
  ensureArkSettings,
  ensureGrokCredential,
  ensureGrokSettings,
  ensureLmstudioSettings,
  ensureOauthSettings,
  readArkApiKey,
  importCliCredentials,
  importCliSettings,
  parseLoginPrompt,
  parseLmstudioModels,
  resolveRelay,
  stripCredential,
} from '../plugins/oauth.js'

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)))

test('parseLoginPrompt reads device-code lines', () => {
  const prompt = parseLoginPrompt(
    '==============================================================\n  Open:  https://auth.x.ai/connect/verify?user_code=ABCD-1234\n  Code:  ABCD-1234\n',
  )
  assert.equal(prompt.url, 'https://auth.x.ai/connect/verify?user_code=ABCD-1234')
  assert.equal(prompt.code, 'ABCD-1234')
  assert.equal(prompt.ok, false)
  assert.equal(prompt.paste, false)
  assert.equal(parseLoginPrompt('Login OK — tokens stored.').ok, true)
  assert.equal(parseLoginPrompt('  Paste: the code from the page\n').paste, true)
})

test('ensureOauthSettings appends grok and opencode-go, not chatgpt or claude', () => {
  const { text, changed } = ensureOauthSettings(
    'ui-onboarding:\n  welcomeNoticeVersion: 2026-08-13.1\n',
    'http://127.0.0.1:8787/v1',
  )
  assert.equal(changed, true)
  assert.match(text, /welcomeNoticeVersion/)
  assert.match(text, /llm-pi-ai:\n  providers:\n    grok:/)
  assert.match(text, /baseURL: http:\/\/127\.0\.0\.1:8787\/v1/)
  assert.doesNotMatch(text, /openai-codex:/)
  assert.doesNotMatch(text, /anthropic:/)
  assert.match(text, /opencode-go:\n      apiKeyEnv: OPENCODE_GO_API_KEY/)
  assert.match(text, /id: grok-4\.6\n          name: Grok 4\.6\n          reasoningEfforts:\n[\s\S]*xhigh: xhigh/)
  assert.match(text, /supportsReasoningEffort: true/)
  assert.equal(ensureOauthSettings(text, 'http://127.0.0.1:8787/v1').changed, false)
})

test('ensureOauthSettings backfills Grok 4.5/4.6 effort levels', () => {
  const old = `llm-pi-ai:
  providers:
    grok:
      displayName: SuperGrok Heavy
      api: openai-completions
      baseURL: http://127.0.0.1:8787/v1
      apiKeyEnv: GROK_RELAY_API_KEY
      models:
        - id: grok-4.5
          name: Grok 4.5
        - id: grok-4.3
          name: Grok 4.3
        - id: grok-4.6
          name: Grok 4.6
        - id: grok-build-0.1
          name: Grok Build 0.1
    openai-codex:
      apiKeyEnv: OPENAI_CODEX_OAUTH
    anthropic:
      apiKeyEnv: ANTHROPIC_OAUTH_TOKEN
`
  const { text, changed } = ensureOauthSettings(old, 'http://127.0.0.1:8787/v1')
  assert.equal(changed, true)
  assert.match(text, /id: grok-4\.5\n          name: Grok 4\.5\n          reasoningEfforts:\n            low: low\n            medium: medium\n            high: high\n        - id: grok-4\.3/)
  assert.match(text, /id: grok-4\.6\n          name: Grok 4\.6\n          reasoningEfforts:\n            low: low\n            medium: medium\n            high: high\n            xhigh: xhigh/)
  assert.match(text, /id: grok-4\.3\n          name: Grok 4\.3\n        - id: grok-4\.6/)
  assert.match(text, /supportsReasoningEffort: true/)
  assert.equal(ensureOauthSettings(text, 'http://127.0.0.1:8787/v1').changed, false)
})

test('ensureGrokSettings inserts grok under an existing providers dict', () => {
  const src = `llm-pi-ai:
  providers:
    openai:
      apiKeyEnv: OPENAI_API_KEY
`
  const { text, changed } = ensureGrokSettings(src, 'http://127.0.0.1:8787/v1')
  assert.equal(changed, true)
  assert.match(text, /providers:\n    grok:\n[\s\S]*    openai:/)
  const already = `llm-pi-ai:
  providers:
    grok:
      apiKeyEnv: GROK_RELAY_API_KEY
    openai-codex:
      apiKeyEnv: OPENAI_CODEX_OAUTH
    anthropic:
      apiKeyEnv: ANTHROPIC_OAUTH_TOKEN
    opencode-go:
      apiKeyEnv: OPENCODE_GO_API_KEY
`
  assert.equal(ensureOauthSettings(already, 'http://127.0.0.1:9999/v1').changed, false)
})

test('ensureGrokCredential is idempotent and keeps other keys', () => {
  const { text, changed } = ensureGrokCredential('DEEPSEEK_API_KEY: secret\n')
  assert.equal(changed, true)
  assert.match(text, /DEEPSEEK_API_KEY: secret/)
  assert.match(text, /GROK_RELAY_API_KEY: grok-relay/)
  assert.equal(ensureGrokCredential(text).changed, false)
})

test('resolveRelay points at grok-relay.mjs by default', () => {
  const r = resolveRelay(
    { root, electron: { app: { isPackaged: false, getAppPath: () => root } } },
    { host: '127.0.0.1', port: 8787 },
  )
  assert.equal(r.error, undefined)
  assert.equal(r.cmd, process.execPath)
  assert.ok(r.entry.endsWith(`${path.sep}grok-relay.mjs`))
  assert.deepEqual(r.args, [r.entry])
})

test('resolveRelay points chatgpt at oauth-relay.mjs', () => {
  const r = resolveRelay(
    { root, electron: { app: { isPackaged: false, getAppPath: () => root } } },
    { script: 'oauth-relay.mjs', extraArgs: ['chatgpt'] },
  )
  assert.equal(r.error, undefined)
  assert.ok(r.entry.endsWith(`${path.sep}oauth-relay.mjs`))
  assert.deepEqual(r.args, [r.entry, 'chatgpt'])
})

test('oauth apply provides even if the relay script is missing', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'shack-oauth-'))
  const ctx = new Context()
  ctx.provide('root', tmp)
  ctx.provide('electron', {
    app: { getPath: () => tmp, isPackaged: false, getAppPath: () => tmp },
    ipcMain: { on() {}, off() {} },
  })
  const stop = await apply(ctx, { cliHome: path.join(tmp, 'no-cli'), hermesEnv: path.join(tmp, 'no-hermes'), lmstudio: '' })
  assert.ok(ctx.get('oauth'))
  assert.ok(ctx.get('grok'))
  assert.equal(ctx.oauth.grok.id, 'grok')
  assert.equal(ctx.oauth.chatgpt, undefined)
  assert.equal(ctx.oauth.claude, undefined)
  assert.match(ctx.grok.error, /grok-relay\.mjs not found/)
  const settings = fs.readFileSync(path.join(tmp, 'dsh', 'settings.yaml'), 'utf8')
  assert.match(settings, /SuperGrok Heavy/)
  assert.match(settings, /ark:\n      displayName: Ark Coding Plan/)
  assert.match(settings, /baseURL: https:\/\/ark\.cn-beijing\.volces\.com\/api\/coding\/v3/)
  assert.doesNotMatch(settings, /openai-codex:/)
  assert.doesNotMatch(settings, /anthropic:/)
  assert.match(settings, /opencode-go:/)
  assert.match(fs.readFileSync(path.join(tmp, 'dsh', '.credentials.yaml'), 'utf8'), /GROK_RELAY_API_KEY/)
  stop()
})

test('stripCredential removes one key and keeps the rest', () => {
  const src = 'GROK_RELAY_API_KEY: grok-relay\nOPENAI_CODEX_OAUTH: "tok"\nDEEPSEEK_API_KEY: sk\n'
  const { text, changed } = stripCredential(src, 'OPENAI_CODEX_OAUTH')
  assert.equal(changed, true)
  assert.doesNotMatch(text, /OPENAI_CODEX_OAUTH/)
  assert.match(text, /GROK_RELAY_API_KEY: grok-relay/)
  assert.match(text, /DEEPSEEK_API_KEY: sk/)
  assert.equal(stripCredential(text, 'OPENAI_CODEX_OAUTH').changed, false)
})

test('importCliCredentials fills missing keys and skips oauth-owned ones', () => {
  const { text, changed } = importCliCredentials(
    'GROK_RELAY_API_KEY: grok-relay\n',
    'DEEPSEEK_API_KEY: sk-test\nOPENCODE_GO_API_KEY: go-test\nOPENAI_CODEX_OAUTH: stolen\n',
  )
  assert.equal(changed, true)
  assert.match(text, /DEEPSEEK_API_KEY: sk-test/)
  assert.match(text, /OPENCODE_GO_API_KEY: go-test/)
  assert.doesNotMatch(text, /OPENAI_CODEX_OAUTH/)
  assert.equal(importCliCredentials(text, 'DEEPSEEK_API_KEY: other\n').changed, false)
})

test('importCliSettings copies agent-default-model once', () => {
  const cli = 'agent-default-model:\n  provider: opencode-go\n  model: deepseek-v4-flash\n'
  const { text, changed } = importCliSettings('', cli)
  assert.equal(changed, true)
  assert.match(text, /provider: opencode-go/)
  assert.equal(importCliSettings(text, cli).changed, false)
})

test('apply imports missing cli keys and default model', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'shack-import-'))
  const cli = path.join(tmp, 'cli')
  fs.mkdirSync(cli)
  fs.writeFileSync(path.join(cli, '.credentials.yaml'), 'DEEPSEEK_API_KEY: sk-test\nOPENCODE_GO_API_KEY: go-test\nOPENAI_CODEX_OAUTH: stolen\n')
  fs.writeFileSync(path.join(cli, 'settings.yaml'), 'agent-default-model:\n  provider: opencode-go\n  model: deepseek-v4-flash\n')
  const ctx = new Context()
  ctx.provide('root', tmp)
  ctx.provide('electron', {
    app: { getPath: () => tmp, isPackaged: false, getAppPath: () => tmp },
    ipcMain: { on() {}, off() {} },
  })
  const stop = await apply(ctx, { cliHome: cli, hermesEnv: path.join(tmp, 'no-hermes'), lmstudio: '' })
  const cred = fs.readFileSync(path.join(tmp, 'dsh', '.credentials.yaml'), 'utf8')
  assert.match(cred, /DEEPSEEK_API_KEY: sk-test/)
  assert.match(cred, /OPENCODE_GO_API_KEY: go-test/)
  assert.doesNotMatch(cred, /OPENAI_CODEX_OAUTH/)
  assert.match(fs.readFileSync(path.join(tmp, 'dsh', 'settings.yaml'), 'utf8'), /provider: opencode-go/)
  stop()
})

test('logout clears the grok state file', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'shack-logout-'))
  const ctx = new Context()
  ctx.provide('root', tmp)
  ctx.provide('electron', {
    app: { getPath: () => tmp, isPackaged: false, getAppPath: () => tmp },
    ipcMain: { on() {}, off() {} },
  })
  const stop = await apply(ctx, { cliHome: path.join(tmp, 'no-cli'), hermesEnv: path.join(tmp, 'no-hermes'), lmstudio: '' })
  const state = path.join(tmp, 'grok-relay-state.json')
  fs.writeFileSync(state, JSON.stringify({ accessToken: 'tok' }))
  ctx.oauth.grok.logout()
  assert.equal(ctx.oauth.grok.authed, false)
  assert.equal(fs.existsSync(state), false)
  stop()
})

test('ensureArkSettings inserts once and stays put', () => {
  const { text, changed } = ensureArkSettings('')
  assert.equal(changed, true)
  assert.match(text, /ark:\n      displayName: Ark Coding Plan/)
  assert.match(text, /baseURL: https:\/\/ark\.cn-beijing\.volces\.com\/api\/coding\/v3/)
  assert.match(text, /id: ark-code-latest/)
  assert.match(text, /id: deepseek-v4-flash-ga-260731/)
  assert.match(text, /id: glm-5\.3/)
  assert.equal(ensureArkSettings(text).changed, false)
})

test('readArkApiKey prefers process env then hermes .env', () => {
  assert.equal(readArkApiKey({ ARK_API_KEY: ' from-env ' }, 'ARK_API_KEY=from-file'), 'from-env')
  assert.equal(readArkApiKey({}, 'ARK_API_KEY="from-file"\n'), 'from-file')
  assert.equal(readArkApiKey({}, ''), '')
  assert.equal(ensureArkCredential('', '').changed, false)
  const { text, changed } = ensureArkCredential('', 'ark-test')
  assert.equal(changed, true)
  assert.match(text, /ARK_API_KEY: ark-test/)
  assert.equal(ensureArkCredential(text, 'other').changed, false)
})

test('apply copies ARK_API_KEY from a hermes .env once', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'shack-ark-'))
  const hermesEnv = path.join(tmp, '.env')
  fs.writeFileSync(hermesEnv, 'ARK_API_KEY=ark-test-key\n')
  const ctx = new Context()
  ctx.provide('root', tmp)
  ctx.provide('electron', {
    app: { getPath: () => tmp, isPackaged: false, getAppPath: () => tmp },
    ipcMain: { on() {}, off() {} },
  })
  const prev = process.env.ARK_API_KEY
  delete process.env.ARK_API_KEY
  try {
    const stop = await apply(ctx, { cliHome: path.join(tmp, 'no-cli'), hermesEnv, lmstudio: '' })
    assert.match(fs.readFileSync(path.join(tmp, 'dsh', '.credentials.yaml'), 'utf8'), /ARK_API_KEY: ark-test-key/)
    stop()
  } finally {
    if (prev !== undefined) process.env.ARK_API_KEY = prev
  }
})

test('ensureLmstudioSettings inserts and refreshes the model list', () => {
  const url = 'http://192.168.86.114:1234/v1'
  const { text, changed } = ensureLmstudioSettings('', url, [{ id: 'qwen2.5-7b', name: 'qwen2.5-7b' }])
  assert.equal(changed, true)
  assert.match(text, /lmstudio:\n      displayName: LM Studio/)
  assert.match(text, /baseURL: http:\/\/192\.168\.86\.114:1234\/v1/)
  assert.match(text, /id: qwen2\.5-7b/)
  const again = ensureLmstudioSettings(text, url, [
    { id: 'qwen2.5-7b', name: 'qwen2.5-7b' },
    { id: 'gemma-3-12b', name: 'gemma-3-12b' },
  ])
  assert.equal(again.changed, true)
  assert.match(again.text, /id: gemma-3-12b/)
  assert.match(again.text, /id: qwen2\.5-7b/)
})

test('ensureLmstudioSettings keeps models when discovery is empty', () => {
  const url = 'http://127.0.0.1:1240/v1'
  const seeded = ensureLmstudioSettings('', 'http://192.168.86.114:1234/v1', [
    { id: 'qwen3.8-27b', name: 'qwen3.8-27b' },
  ]).text
  const { text, changed } = ensureLmstudioSettings(seeded, url, [])
  assert.equal(changed, true)
  assert.match(text, /baseURL: http:\/\/127\.0\.0\.1:1240\/v1/)
  assert.match(text, /id: qwen3\.8-27b/)
  assert.doesNotMatch(text, /id: current/)
})

test('parseLmstudioModels reads OpenAI /v1/models', () => {
  assert.deepEqual(
    parseLmstudioModels({
      data: [
        { id: 'lmstudio-community/Qwen2.5-7B-Instruct-GGUF' },
        { id: 'gemma-3-12b' },
        { id: 'text-embedding-nomic-embed-text-v1.5' },
      ],
    }),
    [
      { id: 'lmstudio-community/Qwen2.5-7B-Instruct-GGUF', name: 'Qwen2.5-7B-Instruct-GGUF' },
      { id: 'gemma-3-12b', name: 'gemma-3-12b' },
    ],
  )
})
