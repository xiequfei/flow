# Flow

Desktop for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness). The running app is a plugin tree. `dsh` is one plugin, not the shell.

```sh
npm install
npm start
```

Mac app (drag into Applications):

```sh
npm run dist
```

That writes `dist/Flow-0.1.0-<arch>.dmg`. The build is unsigned, so first launch is right-click the app → Open. The `.app` ships Node and `dsh`; opening Flow starts Harness. No separate `dsh web` and no system Node required.

`npm test` checks inject, dispose, and plugin resolution.

Add a plugin by dropping `plugins/foo.js` and a row in `flow.json`:

```js
export const name = 'foo'
export const inject = ['tray']
export function apply(ctx) {
  return ctx.tray.add({ label: 'Foo', click: () => {} })
}
```

Disable a row with `"disabled": true`. Swap Harness by replacing the `harness` plugin.

`npm start` (dev) still uses Node on your PATH against the local `node_modules/@deepseek-ai/dsh`. The packaged app uses the bundled runtime.

MIT.

---

## Subscription OAuth (Grok, ChatGPT, Claude)

Header pills next to Preview (Grok / GPT / Claude): click to sign in, click again to sign out.
That opens the provider's login page in your browser. After you approve, pick the
model in Harness **Settings → Models**. Tokens live in Electron userData; a child
process refreshes them. Gold border = signed in.

Harness has no OAuth store, so Flow writes catalog routes into `settings.yaml`:

- **SuperGrok Heavy** — custom provider at `http://127.0.0.1:8787/v1` (`grok-relay`)
- **ChatGPT / Codex** — catalog route `openai-codex` (ChatGPT Plus/Pro), access token in `.credentials.yaml`
- **Claude** — catalog route `anthropic` (Claude Pro/Max), OAuth token in `.credentials.yaml`
- **LM Studio** — Harness talks to `http://127.0.0.1:1240/v1` on the Mac. Flow does not need a working Mac → Linux Wi-Fi hop.

If those catalog keys already exist (you added an API key by hand), the plugin leaves them alone.

### LM Studio reverse bridge

Linux hosts LM Studio. The Mac often cannot open that LAN hop (`No route to host`). Flow therefore listens on `127.0.0.1:1240` for Harness and on `0.0.0.0:1241` for a Linux peer. The Linux box dials out.

1. Copy `lmstudio-bridge.mjs` onto the Linux box (repo, or from the app bundle).
2. Keep LM Studio serving on `127.0.0.1:1234` (or `0.0.0.0:1234`).
3. On Linux, run the command on the **LMS** pill (it uses the Mac LAN IP):

```bash
node lmstudio-bridge.mjs 192.168.86.31
```

4. LMS pill turns gold when a peer is waiting. Pick the model in Harness **Settings → Models**.

If Linux also cannot reach the Mac on **1241** (AP isolation both ways), use Tailscale IPs in that command. Direct LAN to `192.168.86.114:1234` is still tried when no peer is waiting.

CLI:

```bash
node grok-relay.mjs login              # SuperGrok Heavy device code
node grok-relay.mjs                    # proxy on :8787
node oauth-relay.mjs chatgpt login     # ChatGPT / Codex device code
node oauth-relay.mjs claude login      # Claude — paste the code from the page
node oauth-relay.mjs chatgpt serve     # keep the Codex token fresh
node oauth-relay.mjs claude serve
```

### SuperGrok Heavy models (live list)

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
- **`401 No valid xAI OAuth token`** — click **Grok** next to Preview, or `node grok-relay.mjs login`.
- **ChatGPT / Codex `Provider is not configured`** — sign in once so `OPENAI_CODEX_OAUTH` lands in `.credentials.yaml`. Needs ChatGPT Plus/Pro, not an API key.
- **Claude 400 `"Error"` on Sonnet/Opus** — OAuth tokens must look like `sk-ant-oat…`. Sign in again; Harness/pi-ai already injects the Claude Code identity prefix.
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

