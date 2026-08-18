import assert from 'node:assert/strict'
import test from 'node:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Context } from '../src/kernel.js'
import {
  apply,
  ensureGrokCredential,
  ensureGrokSettings,
  ensureOauthSettings,
  parseLoginPrompt,
  resolveRelay,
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

test('ensureOauthSettings appends grok, chatgpt, and claude routes', () => {
  const { text, changed } = ensureOauthSettings(
    'ui-onboarding:\n  welcomeNoticeVersion: 2026-08-13.1\n',
    'http://127.0.0.1:8787/v1',
  )
  assert.equal(changed, true)
  assert.match(text, /welcomeNoticeVersion/)
  assert.match(text, /llm-pi-ai:\n  providers:\n    grok:/)
  assert.match(text, /baseURL: http:\/\/127\.0\.0\.1:8787\/v1/)
  assert.match(text, /openai-codex:\n      apiKeyEnv: OPENAI_CODEX_OAUTH/)
  assert.match(text, /anthropic:\n      apiKeyEnv: ANTHROPIC_OAUTH_TOKEN/)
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

test('oauth apply provides even if the relay script is missing', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'shack-oauth-'))
  const ctx = new Context()
  ctx.provide('root', tmp)
  ctx.provide('electron', {
    app: { getPath: () => tmp, isPackaged: false, getAppPath: () => tmp },
    ipcMain: { on() {}, off() {} },
  })
  ctx.provide('layout', { setRailWidth() {}, rail: { webContents: { loadFile() {} } } })
  const stop = apply(ctx, {})
  assert.ok(ctx.get('oauth'))
  assert.ok(ctx.get('grok'))
  assert.equal(ctx.oauth.grok.id, 'grok')
  assert.equal(ctx.oauth.chatgpt.id, 'chatgpt')
  assert.equal(ctx.oauth.claude.id, 'claude')
  assert.match(ctx.grok.error, /grok-relay\.mjs not found/)
  assert.match(ctx.oauth.chatgpt.error, /oauth-relay\.mjs not found/)
  const settings = fs.readFileSync(path.join(tmp, 'dsh', 'settings.yaml'), 'utf8')
  assert.match(settings, /SuperGrok Heavy/)
  assert.match(settings, /openai-codex:/)
  assert.match(settings, /anthropic:/)
  assert.match(fs.readFileSync(path.join(tmp, 'dsh', '.credentials.yaml'), 'utf8'), /GROK_RELAY_API_KEY/)
  stop()
})
