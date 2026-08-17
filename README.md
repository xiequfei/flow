# DeepShack

Desktop for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness). The running app is a plugin tree. `dsh` is one plugin, not the shell.

```sh
npm install
npm start
```

Mac app (drag into Applications):

```sh
npm run dist
```

That writes `dist/DeepShack-0.1.0-<arch>.dmg`. The build is unsigned, so first launch is right-click the app → Open. Recipients still need Node.js 22+ (Homebrew or nodejs.org) so the harness plugin can spawn `dsh`.

`npm test` checks inject, dispose, and plugin resolution.

Add a plugin by dropping `plugins/foo.js` and a row in `deepshack.json`:

```js
export const name = 'foo'
export const inject = ['tray']
export function apply(ctx) {
  return ctx.tray.add({ label: 'Foo', click: () => {} })
}
```

Disable a row with `"disabled": true`. Swap Harness by replacing the `harness` plugin.

Node.js 22+ on `PATH` is required so the harness plugin can spawn `dsh` with system Node (Electron cannot load dsh native modules). First launch may run `npx @deepseek-ai/dsh` unless you `npm install @deepseek-ai/dsh`.

MIT.

---

## grok-relay — Grok Heavy subscription → OpenAI-compatible endpoint

Authenticates with your **Grok (SuperGrok Heavy)** subscription through xAI's
official OAuth device-code flow, then serves an OpenAI-compatible proxy at
`http://127.0.0.1:8787/v1` that forwards to `https://api.x.ai/v1` with a
fresh access token — **auto-refreshing in the background** so it stays
logged in indefinitely.

Verified against the live API (2026-08): chat completions, SSE streaming, and
the Responses API all work with the Heavy subscription's OAuth token, and the
`/v1/models` endpoint returns the full live entitlement list.

Zero dependencies. Requires Node ≥ 18 (tested on Node 26).

### Quick start

```bash
node grok-relay.mjs login   # one-time: approve the xAI device-code page in your browser
node grok-relay.mjs         # serve the proxy on http://127.0.0.1:8787
```

Other commands: `node grok-relay.mjs status` · `node grok-relay.mjs logout`

### Wire it into DSH (this GUI)

1. Start the relay: `node grok-relay.mjs` (from this directory).
2. In DSH go to **Settings → Models → Add custom provider**:
   - **Endpoint (baseUrl):** `http://127.0.0.1:8787/v1`
   - **Protocol:** `openai-completions` (Responses API also works)
   - **API key:** any non-empty value (e.g. `grok-relay`) — the relay binds to
     127.0.0.1 and does not check it; it always authenticates upstream with
     your OAuth token.
   - **Models:** add ids from the live list below (or hit
     `http://127.0.0.1:8787/v1/models` to fetch it).
3. Pick a model in the composer. Done.

### Models your Heavy subscription currently entitles (live list)

```
grok-4.20-0309-non-reasoning   grok-4.20-0309-reasoning   grok-4.20-multi-agent-0309
grok-4.3                       grok-4.5                   grok-4.6
grok-build-0.1                 grok-imagine-image         grok-imagine-image-2.0
grok-imagine-image-quality     grok-imagine-video         grok-imagine-video-1.5
```

Any model id passes through even if unlisted — xAI's backend decides what the
subscription entitles.

### Keep it running (macOS launchd)

Save to `~/Library/LaunchAgents/com.local.grok-relay.plist` (adjust paths),
then `launchctl load ~/Library/LaunchAgents/com.local.grok-relay.plist`:

```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>com.local.grok-relay</string>
  <key>ProgramArguments</key>
  <array>
    <string>/usr/local/bin/node</string>
    <string>/Users/fx/DeepShack/grok-relay.mjs</string>
  </array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>WorkingDirectory</key><string>/Users/fx/DeepShack</string>
  <key>StandardOutPath</key><string>/tmp/grok-relay.log</string>
  <key>StandardErrorPath</key><string>/tmp/grok-relay.err.log</string>
</dict>
</plist>
```

(`which node` gives the real node path.)

### How it works

- **Login:** RFC 8628 device-code flow against `auth.x.ai` with the same
  client id/scope the pi-ai ecosystem uses
  (`openid profile email offline_access grok-cli:access api:access`). You
  approve on xAI's page; the relay stores `accessToken`, `refreshToken`, and
  expiry in `.grok-relay-state.json` (mode 0600, gitignored).
- **Serving:** every `/v1/*` request is proxied verbatim to
  `https://api.x.ai/v1/*` with `Authorization: Bearer <token>`; SSE streams
  are piped through without buffering.
- **Refresh:** 5 minutes before expiry, the relay refreshes via the
  `refresh_token` grant (rotating the refresh token if xAI issues a new one).
  If the refresh ever fails as `invalid_grant`, tokens are cleared and the
  relay answers `401` with instructions to re-run `login`.
- **Models:** `/v1/models` returns xAI's live entitlement list; it falls back
  to a static snapshot only if the upstream call fails.

### Configuration

| Env var | Default | Purpose |
|---|---|---|
| `GROK_RELAY_PORT` | `8787` | listen port |
| `GROK_RELAY_HOST` | `127.0.0.1` | bind address (keep localhost) |
| `GROK_RELAY_STATE` | `./.grok-relay-state.json` | token state file path |

### Troubleshooting

- **`403` from xAI with an OAuth token** — entitlement check. xAI's backend
  has enforced Heavy-only for the OAuth API path at times; standard
  SuperGrok accounts have been seen getting 403s. Heavy is the supported
  tier. The relay surfaces xAI's error body verbatim so you can read it.
- **`401 No valid xAI OAuth token`** — run `node grok-relay.mjs login` again.
- **`node grok-relay.mjs status` shows ~360 min** — xAI reports a long TTL;
  the relay refreshes lazily before expiry regardless.

---

## Cursor Ultra — status (not wired, by design)

**There is no official OAuth/API for Cursor subscriptions.** Cursor does not
expose a public API for the Ultra plan, and there is no `cursor` provider in
DSH's model catalog. The only community approaches are unofficial:

1. **Token scrape** — read the JWT out of the Cursor IDE's local storage
   (`~/.cursor` / electron storage) and use it against Cursor's internal
   gateway. Works until the token or endpoint changes.
2. **Gateway proxy** — run a local proxy that logs in via the Cursor website
   session and relays requests through Cursor's internal model gateway.

Both **violate Cursor's ToS**, break silently on every Cursor update, and
carry a real risk of account suspension. DSH has no native support either
way, so using Cursor models from DSH would require one of these bridges plus
a custom-provider entry pointing at the bridge — you explicitly declined to
build that here, so this repo wires **Grok only**. If you change your mind,
the relay's proxy shape (generic `/v1/*` pass-through) is the exact template
a Cursor bridge would need to slot into DSH.

