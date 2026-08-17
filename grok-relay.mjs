#!/usr/bin/env node
/**
 * grok-relay.mjs — xAI Grok-subscription OAuth relay for DSH (and any
 * OpenAI-compatible client).
 *
 * Authenticates with your Grok (SuperGrok Heavy / X Premium) subscription via
 * xAI's official OAuth device-code flow, then exposes an OpenAI-compatible
 * proxy at http://127.0.0.1:8787/v1 that forwards to https://api.x.ai/v1 with
 * a fresh access token, auto-refreshing in the background.
 *
 * Usage:
 *   node grok-relay.mjs login    # one-time browser login (device code)
 *   node grok-relay.mjs status   # show token state
 *   node grok-relay.mjs logout   # forget stored tokens
 *   node grok-relay.mjs          # serve the proxy (default)
 *
 * Env:
 *   GROK_RELAY_PORT   port to listen on            (default 8787)
 *   GROK_RELAY_HOST   bind address                 (default 127.0.0.1)
 *   GROK_RELAY_STATE  path to the token state file (default ./.grok-relay-state.json)
 *
 * The access token is consumed the same way pi-ai/DSH consume an xAI OAuth
 * login: as a Bearer API key against https://api.x.ai/v1. The scope below
 * (grok-cli:access api:access) is what grants API access to subscription
 * holders; xAI's backend has enforced Heavy-only for this flow at times, so
 * the Heavy tier is the one this is built for.
 *
 * Zero dependencies — requires Node >= 18 (fetch, AbortSignal, Readable).
 */
import { createServer } from "node:http";
import { Readable } from "node:stream";
import { readFileSync, writeFileSync, chmodSync, rmSync, existsSync } from "node:fs";
import { resolve } from "node:path";

// ---------------------------------------------------------------------------
// xAI OAuth constants (same client id / scope the pi-ai ecosystem uses)
// ---------------------------------------------------------------------------
const XAI_CLIENT_ID = "b1a00492-073a-47ea-816f-4c329264a828";
const XAI_SCOPE = "openid profile email offline_access grok-cli:access api:access";
const XAI_DEVICE_URL = "https://auth.x.ai/oauth2/device/code";
const XAI_TOKEN_URL = "https://auth.x.ai/oauth2/token";
// Host only — incoming paths already carry the /v1 prefix.
const XAI_API_HOST = "https://api.x.ai";
const XAI_API_BASE = XAI_API_HOST + "/v1";

const REFRESH_SKEW_MS = 5 * 60 * 1000; // refresh 5 min before reported expiry
const DEFAULT_TOKEN_TTL_SECONDS = 3600;
const STATE_FILE = resolve(process.env.GROK_RELAY_STATE ?? "./.grok-relay-state.json");

// Models advertised on GET /v1/models — the proxy prefers xAI's live
// entitlement list (what your subscription actually unlocks, aliases and
// all), falling back to this static snapshot of the pi-ai xAI catalog when
// the upstream list is unavailable. Any model id passes through either way.
const CATALOG_MODELS = [
  { id: "grok-4.3", name: "Grok 4.3" },
  { id: "grok-4.5", name: "Grok 4.5" },
  { id: "grok-build-0.1", name: "Grok Build 0.1" },
];

// ---------------------------------------------------------------------------
// Token state
// ---------------------------------------------------------------------------
const statePath = STATE_FILE;

function loadState() {
  try {
    const raw = readFileSync(statePath, "utf8");
    const s = JSON.parse(raw);
    if (s && typeof s.accessToken === "string") return s;
  } catch {
    /* missing or corrupt — treated as logged out */
  }
  return null;
}

function saveState(state) {
  writeFileSync(statePath, JSON.stringify(state, null, 2), { mode: 0o600 });
  try {
    chmodSync(statePath, 0o600);
  } catch {
    /* best effort */
  }
}

function clearState() {
  if (existsSync(statePath)) rmSync(statePath);
}

// ---------------------------------------------------------------------------
// OAuth device-code flow (RFC 8628)
// ---------------------------------------------------------------------------
async function postForm(url, fields, signal) {
  const res = await fetch(url, {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams(fields),
    signal,
  });
  let body;
  try {
    body = await res.json();
  } catch {
    body = {};
  }
  return { ok: res.ok, status: res.status, body };
}

function fail(action, response) {
  const err = typeof response.body?.error === "string" ? response.body.error : undefined;
  const desc = typeof response.body?.error_description === "string" ? response.body.error_description : undefined;
  const detail = [err, desc].filter(Boolean).join(": ");
  return new Error(`xAI OAuth ${action} failed (HTTP ${response.status})${detail ? `: ${detail}` : ""}`);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function deviceLogin() {
  const device = await postForm(
    XAI_DEVICE_URL,
    { client_id: XAI_CLIENT_ID, scope: XAI_SCOPE, referrer: "grok-relay" },
    AbortSignal.timeout(15_000),
  );
  if (!device.ok) throw fail("device authorization", device);
  const { device_code, user_code, verification_uri, verification_uri_complete, interval, expires_in } = device.body;
  if (!device_code || !user_code) throw new Error("xAI device authorization response missing device_code/user_code");

  const verifyUrl = verification_uri_complete ?? verification_uri;
  const pollIntervalMs = Number.isFinite(interval) && interval > 0 ? interval * 1000 : 5000;
  const deadline = Date.now() + (Number.isFinite(expires_in) && expires_in > 0 ? expires_in : 600) * 1000;

  console.log("\n==============================================================");
  console.log("  xAI OAuth — approve this login in your browser");
  console.log("==============================================================");
  console.log(`  Open:  ${verifyUrl}`);
  if (!verification_uri_complete) console.log(`  Code:  ${user_code}`);
  console.log("==============================================================\n");

  // Wait a beat before the first poll so the browser page is up.
  await sleep(3000);
  let waitedBeforeSlowDown = false;
  while (Date.now() < deadline) {
    const res = await postForm(
      XAI_TOKEN_URL,
      { grant_type: "urn:ietf:params:oauth:grant-type:device_code", client_id: XAI_CLIENT_ID, device_code },
      AbortSignal.timeout(15_000),
    );
    if (res.ok) {
      const { access_token, refresh_token, expires_in } = res.body;
      if (!access_token || !refresh_token) throw new Error("xAI token response missing access_token/refresh_token");
      const state = {
        accessToken: access_token,
        refreshToken: refresh_token,
        expiresAt: Date.now() + (Number.isFinite(expires_in) && expires_in > 0 ? expires_in : DEFAULT_TOKEN_TTL_SECONDS) * 1000,
      };
      saveState(state);
      console.log("Login OK — tokens stored. Start the relay with:  node grok-relay.mjs");
      return state;
    }
    const error = res.body?.error;
    if (error === "authorization_pending") {
      await sleep(pollIntervalMs);
      continue;
    }
    if (error === "slow_down") {
      await sleep(pollIntervalMs + 5000);
      continue;
    }
    if (error === "access_denied" || error === "authorization_denied") throw new Error("xAI device authorization was denied");
    if (error === "expired_token") throw new Error("xAI device code expired — run login again");
    throw fail("device token polling", res);
  }
  throw new Error("xAI device code expired (timeout) — run login again");
}

// ---------------------------------------------------------------------------
// Token refresh
// ---------------------------------------------------------------------------
let refreshing = null;

function refreshToken() {
  refreshing ??= (async () => {
    try {
      const state = loadState();
      if (!state) throw new Error("LOGIN_REQUIRED");
      const res = await postForm(
        XAI_TOKEN_URL,
        { grant_type: "refresh_token", client_id: XAI_CLIENT_ID, refresh_token: state.refreshToken },
        AbortSignal.timeout(15_000),
      );
      if (!res.ok) {
        const err = typeof res.body?.error === "string" ? res.body.error : String(res.status);
        if (err === "invalid_grant" || res.status === 401 || res.status === 400) {
          clearState();
          throw new Error("LOGIN_REQUIRED");
        }
        throw fail("token refresh", res);
      }
      const { access_token, refresh_token, expires_in } = res.body;
      // xAI may omit refresh_token on refresh when it is not rotated.
      const next = {
        accessToken: access_token ?? state.accessToken,
        refreshToken: refresh_token ?? state.refreshToken,
        expiresAt: Date.now() + (Number.isFinite(expires_in) && expires_in > 0 ? expires_in : DEFAULT_TOKEN_TTL_SECONDS) * 1000,
      };
      saveState(next);
      console.error(`[relay] token refreshed, valid until ${new Date(next.expiresAt).toISOString()}`);
      return next;
    } finally {
      refreshing = null;
    }
  })();
  return refreshing;
}

async function ensureFreshToken() {
  const state = loadState();
  if (!state) throw new Error("LOGIN_REQUIRED");
  if (Date.now() + REFRESH_SKEW_MS >= state.expiresAt) {
    const fresh = await refreshToken();
    return fresh.accessToken;
  }
  return state.accessToken;
}

// ---------------------------------------------------------------------------
// HTTP proxy
// ---------------------------------------------------------------------------
function json(res, status, value) {
  const body = JSON.stringify(value);
  res.writeHead(status, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) });
  res.end(body);
}

function handleModels(res) {
  // Static fallback (catalog snapshot) used only if the upstream list fails.
  json(res, 200, {
    object: "list",
    data: CATALOG_MODELS.map((m) => ({
      id: m.id,
      object: "model",
      created: 0,
      owned_by: "xai",
      name: m.name,
    })),
  });
}

async function handleLiveModels(req, res) {
  let token;
  try {
    token = await ensureFreshToken();
  } catch (err) {
    console.error(`[relay] models: ${err.message}`);
    json(res, err.message === "LOGIN_REQUIRED" ? 401 : 502, {
      error: { message: err.message === "LOGIN_REQUIRED" ? "No valid xAI OAuth token. Run: node grok-relay.mjs login" : `xAI token error: ${err.message}`, type: "invalid_request_error" },
    });
    return;
  }
  try {
    const upstreamRes = await fetch(`${XAI_API_HOST}/v1/models`, {
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json", "User-Agent": "grok-relay/0.1" },
      signal: AbortSignal.timeout(15_000),
    });
    const body = await upstreamRes.text();
    if (!upstreamRes.ok) throw new Error(`upstream models HTTP ${upstreamRes.status}: ${body.slice(0, 200)}`);
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(body);
  } catch (err) {
    console.error(`[relay] live model list failed (${err.message}) — serving static catalog`);
    handleModels(res);
  }
}

async function handleProxy(req, res, url) {
  let token;
  try {
    token = await ensureFreshToken();
  } catch (err) {
    const needsLogin = err.message === "LOGIN_REQUIRED";
    console.error(`[relay] ${needsLogin ? "no valid OAuth token" : "token error: " + err.message}`);
    json(res, needsLogin ? 401 : 502, {
      error: {
        message: needsLogin
          ? "No valid xAI OAuth token. Run: node grok-relay.mjs login"
          : `xAI token error: ${err.message}`,
        type: "invalid_request_error",
      },
    });
    return;
  }

  const upstream = XAI_API_HOST + url.pathname + url.search;
  const started = Date.now();

  // Buffer the incoming body (chat completions payloads are small; keeps the
  // upstream request a plain fetch).
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const body = Buffer.concat(chunks);

  let upstreamRes;
  try {
    upstreamRes = await fetch(upstream, {
      method: req.method ?? "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": req.headers["content-type"] ?? "application/json",
        Accept: req.headers["accept"] ?? "application/json",
        "User-Agent": "grok-relay/0.1",
      },
      body: body.length > 0 ? body : undefined,
      signal: AbortSignal.timeout(30 * 60 * 1000),
    });
  } catch (err) {
    console.error(`[relay] upstream request failed: ${err.message}`);
    json(res, 502, { error: { message: `Upstream xAI request failed: ${err.message}`, type: "api_error" } });
    return;
  }

  const status = upstreamRes.status;
  const contentType = upstreamRes.headers.get("content-type") ?? "application/json";

  if (status === 401 || status === 403) {
    const text = await upstreamRes.text();
    // 403 from api.x.ai with an OAuth token usually means the entitlement
    // check failed for your tier — surface the body verbatim.
    console.error(`[relay] xAI rejected the request (HTTP ${status}): ${text.slice(0, 500)}`);
    res.writeHead(status, { "Content-Type": contentType });
    res.end(text);
    return;
  }

  console.error(`[relay] ${req.method} ${url.pathname} -> ${status} in ${Date.now() - started}ms`);
  res.writeHead(status, {
    "Content-Type": contentType,
    ...(upstreamRes.headers.get("cache-control") ? { "Cache-Control": upstreamRes.headers.get("cache-control") } : {}),
  });
  Readable.fromWeb(upstreamRes.body).pipe(res);
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host ?? "localhost"}`);
  try {
    if (url.pathname === "/healthz" || url.pathname === "/") {
      const state = loadState();
      json(res, 200, {
        ok: true,
        authed: state !== null && Date.now() + REFRESH_SKEW_MS < state.expiresAt,
        expiresAt: state ? new Date(state.expiresAt).toISOString() : null,
        baseUrl: XAI_API_BASE,
        models: CATALOG_MODELS.map((m) => m.id),
        hint: state
          ? "Proxy ready. Point DSH's custom provider at http://127.0.0.1:PORT/v1"
          : "Not logged in. Run: node grok-relay.mjs login",
      });
      return;
    }
    if (url.pathname === "/v1/models" && (req.method ?? "GET") === "GET") {
      await handleLiveModels(req, res);
      return;
    }
    if (!url.pathname.startsWith("/v1/")) {
      json(res, 404, { error: { message: "Not found. This is an OpenAI-compatible proxy: /v1/chat/completions, /v1/responses, /v1/models", type: "invalid_request_error" } });
      return;
    }
    await handleProxy(req, res, url);
  } catch (err) {
    console.error(`[relay] request failed: ${err.message}`);
    if (!res.headersSent) json(res, 500, { error: { message: `Relay error: ${err.message}`, type: "api_error" } });
    else res.end();
  }
});

function serve() {
  const port = Number.parseInt(process.env.GROK_RELAY_PORT ?? "8787", 10);
  const host = process.env.GROK_RELAY_HOST ?? "127.0.0.1";
  server.listen(port, host, () => {
    console.log(`grok-relay listening on http://${host}:${port} (proxy -> ${XAI_API_BASE})`);
    console.log(`  status:  http://${host}:${port}/healthz`);
    console.log(`  DSH:     Settings > Models > custom provider, baseUrl http://${host}:${port}/v1`);
    const state = loadState();
    if (!state) console.log("  NOTE:    not logged in yet — run: node grok-relay.mjs login");
    else if (Date.now() + REFRESH_SKEW_MS >= state.expiresAt) console.log("  NOTE:    token expiring — refresh happens lazily on first request");
  });
  server.on("error", (err) => {
    console.error(`[grok-relay] listen failed: ${err.message}`);
    process.exit(1);
  });
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------
const command = process.argv[2] ?? "serve";
try {
  if (command === "login") {
    await deviceLogin();
  } else if (command === "status") {
    const state = loadState();
    if (!state) {
      console.log("Not logged in. Run: node grok-relay.mjs login");
    } else {
      const validForMin = Math.round((state.expiresAt - Date.now()) / 60000);
      console.log(`Logged in. Access token ${validForMin > 0 ? `valid for ~${validForMin} min` : "expiring/expired (auto-refreshes on next request)"}.`);
      console.log(`State file: ${statePath}`);
    }
  } else if (command === "logout") {
    clearState();
    console.log("Tokens forgotten.");
  } else if (command === "serve") {
    serve();
  } else {
    console.error(`Unknown command: ${command}\nUsage: node grok-relay.mjs [login|status|logout|serve]`);
    process.exit(2);
  }
} catch (err) {
  console.error(`[grok-relay] ${err.message}`);
  process.exit(1);
}
