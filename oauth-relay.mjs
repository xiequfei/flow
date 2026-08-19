#!/usr/bin/env node
/**
 * oauth-relay.mjs — ChatGPT/Codex and Claude subscription OAuth for DSH.
 *
 * DSH has no OAuth store. This logs in with the same public CLI client ids
 * pi-ai uses, then writes the access token into Harness `.credentials.yaml`
 * and refreshes it in the background. Catalog routes `openai-codex` and
 * `anthropic` consume those tokens as apiKeyEnv values.
 *
 *   node oauth-relay.mjs chatgpt login
 *   node oauth-relay.mjs claude login
 *   node oauth-relay.mjs chatgpt serve
 *
 * Env: OAUTH_RELAY_STATE, OAUTH_RELAY_CREDENTIALS, OAUTH_RELAY_CRED_KEY
 */
import { createHash, randomBytes } from "node:crypto";
import { createInterface } from "node:readline";
import { chmodSync, existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const REFRESH_SKEW_MS = 5 * 60 * 1000;
const DEFAULT_TTL_MS = 3600 * 1000;

const CHATGPT = {
  clientId: "app_EMoamEEZ73f0CkXaXp7hrann",
  token: "https://auth.openai.com/oauth/token",
  deviceUser: "https://auth.openai.com/api/accounts/deviceauth/usercode",
  deviceToken: "https://auth.openai.com/api/accounts/deviceauth/token",
  deviceVerify: "https://auth.openai.com/codex/device",
  deviceRedirect: "https://auth.openai.com/deviceauth/callback",
  scope: "openid profile email offline_access",
  credKey: "OPENAI_CODEX_OAUTH",
};

const CLAUDE = {
  clientId: "9d1c250a-e61b-44d9-88ed-5944d1962f5e",
  authorize: "https://claude.ai/oauth/authorize",
  token: "https://platform.claude.com/v1/oauth/token",
  redirect: "https://console.anthropic.com/oauth/code/callback",
  scope: "org:create_api_key user:profile user:inference",
  credKey: "ANTHROPIC_OAUTH_TOKEN",
};

const PROVIDERS = { chatgpt: CHATGPT, claude: CLAUDE };
const name = process.argv[2];
const command = process.argv[3] ?? "serve";
const spec = PROVIDERS[name];
if (!spec) {
  console.error("Usage: node oauth-relay.mjs <chatgpt|claude> [login|status|logout|serve]");
  process.exit(2);
}

const STATE_FILE = resolve(process.env.OAUTH_RELAY_STATE ?? `./.${name}-relay-state.json`);
const CRED_FILE = process.env.OAUTH_RELAY_CREDENTIALS ? resolve(process.env.OAUTH_RELAY_CREDENTIALS) : null;
const CRED_KEY = process.env.OAUTH_RELAY_CRED_KEY ?? spec.credKey;

function loadState() {
  try {
    const s = JSON.parse(readFileSync(STATE_FILE, "utf8"));
    if (s && typeof s.accessToken === "string") return s;
  } catch {
    /* logged out */
  }
  return null;
}

function saveState(state) {
  writeFileSync(STATE_FILE, JSON.stringify(state, null, 2), { mode: 0o600 });
  try {
    chmodSync(STATE_FILE, 0o600);
  } catch {
    /* best effort */
  }
}

function clearState() {
  if (existsSync(STATE_FILE)) rmSync(STATE_FILE);
}

function upsertCredential(text, key, value) {
  const line = `${key}: ${JSON.stringify(value)}`;
  const re = new RegExp(`^${key}:.*$`, "m");
  if (re.test(text)) return text.replace(re, line);
  const prefix = text === "" || text.endsWith("\n") ? text : text + "\n";
  return prefix + line + "\n";
}

function writeCredential(value) {
  if (!CRED_FILE) return;
  let current = "";
  try {
    current = readFileSync(CRED_FILE, "utf8");
  } catch {
    /* missing */
  }
  const next = upsertCredential(current, CRED_KEY, value);
  const tmp = CRED_FILE + ".tmp";
  writeFileSync(tmp, next, { mode: 0o600 });
  renameSync(tmp, CRED_FILE);
  try {
    chmodSync(CRED_FILE, 0o600);
  } catch {
    /* best effort */
  }
}

function removeCredential() {
  if (!CRED_FILE || !existsSync(CRED_FILE)) return;
  const current = readFileSync(CRED_FILE, "utf8");
  const next = current.replace(new RegExp(`^${CRED_KEY}:.*(?:\\r?\\n)?`, "m"), "");
  if (next === current) return;
  const tmp = CRED_FILE + ".tmp";
  writeFileSync(tmp, next, { mode: 0o600 });
  renameSync(tmp, CRED_FILE);
  try {
    chmodSync(CRED_FILE, 0o600);
  } catch {
    /* best effort */
  }
}

async function post(url, { json, form, signal }) {
  const headers = { Accept: "application/json" };
  let body;
  if (form) {
    headers["Content-Type"] = "application/x-www-form-urlencoded";
    body = new URLSearchParams(form);
  } else {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(json);
  }
  const res = await fetch(url, { method: "POST", headers, body, signal });
  const text = await res.text();
  let parsed = {};
  try {
    parsed = JSON.parse(text);
  } catch {
    /* not json */
  }
  return { ok: res.ok, status: res.status, body: parsed, text };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function pkce() {
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  return { verifier, challenge };
}

function parsePaste(input) {
  const value = input.trim();
  if (!value) return {};
  try {
    const url = new URL(value);
    return { code: url.searchParams.get("code") ?? undefined, state: url.searchParams.get("state") ?? undefined };
  } catch {
    /* not a url */
  }
  if (value.includes("#")) {
    const [code, state] = value.split("#", 2);
    return { code, state };
  }
  if (value.includes("code=")) {
    const params = new URLSearchParams(value.startsWith("?") ? value.slice(1) : value);
    return { code: params.get("code") ?? undefined, state: params.get("state") ?? undefined };
  }
  return { code: value };
}

function readLine(prompt) {
  return new Promise((resolveLine) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    rl.question(prompt, (line) => {
      rl.close();
      resolveLine(line);
    });
  });
}

function tokenState(body, extra = {}) {
  if (!body?.access_token || !body.refresh_token) throw new Error("token response missing access_token/refresh_token");
  const ttl = Number.isFinite(body.expires_in) && body.expires_in > 0 ? body.expires_in * 1000 : DEFAULT_TTL_MS;
  return { accessToken: body.access_token, refreshToken: body.refresh_token, expiresAt: Date.now() + ttl, ...extra };
}

async function chatgptDeviceLogin() {
  const start = await post(CHATGPT.deviceUser, { json: { client_id: CHATGPT.clientId }, signal: AbortSignal.timeout(15_000) });
  if (!start.ok) throw new Error(`ChatGPT device code failed (HTTP ${start.status}): ${start.text.slice(0, 200)}`);
  const deviceAuthId = start.body.device_auth_id;
  const userCode = start.body.user_code;
  const interval = Number(start.body.interval) > 0 ? Number(start.body.interval) * 1000 : 5000;
  if (!deviceAuthId || !userCode) throw new Error("ChatGPT device code response missing device_auth_id/user_code");
  console.log("\n==============================================================");
  console.log("  ChatGPT / Codex OAuth — approve this login in your browser");
  console.log("==============================================================");
  console.log(`  Open:  ${CHATGPT.deviceVerify}`);
  console.log(`  Code:  ${userCode}`);
  console.log("==============================================================\n");
  const deadline = Date.now() + 15 * 60 * 1000;
  await sleep(3000);
  while (Date.now() < deadline) {
    const res = await post(CHATGPT.deviceToken, {
      json: { device_auth_id: deviceAuthId, user_code: userCode },
      signal: AbortSignal.timeout(15_000),
    });
    if (res.ok && res.body.authorization_code && res.body.code_verifier) {
      const tok = await post(CHATGPT.token, {
        form: {
          grant_type: "authorization_code",
          client_id: CHATGPT.clientId,
          code: res.body.authorization_code,
          code_verifier: res.body.code_verifier,
          redirect_uri: CHATGPT.deviceRedirect,
        },
        signal: AbortSignal.timeout(15_000),
      });
      if (!tok.ok) throw new Error(`ChatGPT token exchange failed (HTTP ${tok.status}): ${tok.text.slice(0, 200)}`);
      return tokenState(tok.body);
    }
    const err = res.body?.error;
    const code = typeof err === "object" ? err?.code : err;
    if (res.status === 403 || res.status === 404 || code === "deviceauth_authorization_pending") {
      await sleep(interval);
      continue;
    }
    if (code === "slow_down") {
      await sleep(interval + 5000);
      continue;
    }
    throw new Error(`ChatGPT device poll failed (HTTP ${res.status}): ${res.text.slice(0, 200)}`);
  }
  throw new Error("ChatGPT device code expired — run login again");
}

async function claudeLogin() {
  const { verifier, challenge } = pkce();
  const url = new URL(CLAUDE.authorize);
  url.searchParams.set("code", "true");
  url.searchParams.set("client_id", CLAUDE.clientId);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("redirect_uri", CLAUDE.redirect);
  url.searchParams.set("scope", CLAUDE.scope);
  url.searchParams.set("code_challenge", challenge);
  url.searchParams.set("code_challenge_method", "S256");
  url.searchParams.set("state", verifier);
  console.log("\n==============================================================");
  console.log("  Claude OAuth — approve this login in your browser");
  console.log("==============================================================");
  console.log(`  Open:  ${url}`);
  console.log("  Paste: the code from the page (code#state) then Enter");
  console.log("==============================================================\n");
  const parsed = parsePaste(await readLine(""));
  if (!parsed.code) throw new Error("Missing authorization code");
  const state = parsed.state ?? verifier;
  const tok = await post(CLAUDE.token, {
    json: {
      grant_type: "authorization_code",
      client_id: CLAUDE.clientId,
      code: parsed.code,
      state,
      redirect_uri: CLAUDE.redirect,
      code_verifier: verifier,
    },
    signal: AbortSignal.timeout(60_000),
  });
  if (!tok.ok) throw new Error(`Claude token exchange failed (HTTP ${tok.status}): ${tok.text.slice(0, 200)}`);
  return tokenState(tok.body);
}

async function login() {
  let state;
  if (name === "chatgpt") state = await chatgptDeviceLogin();
  else state = await claudeLogin();
  saveState(state);
  writeCredential(state.accessToken);
  console.log("Login OK — tokens stored. Harness will pick them up from Settings → Models.");
}

async function refresh(state) {
  const res =
    name === "chatgpt"
      ? await post(CHATGPT.token, {
          form: { grant_type: "refresh_token", refresh_token: state.refreshToken, client_id: CHATGPT.clientId },
          signal: AbortSignal.timeout(15_000),
        })
      : await post(CLAUDE.token, {
          json: { grant_type: "refresh_token", client_id: CLAUDE.clientId, refresh_token: state.refreshToken },
          signal: AbortSignal.timeout(30_000),
        });
  if (!res.ok) {
    const err = typeof res.body?.error === "string" ? res.body.error : String(res.status);
    if (err === "invalid_grant" || res.status === 401 || res.status === 400) {
      clearState();
      throw new Error("LOGIN_REQUIRED");
    }
    throw new Error(`${name} refresh failed (HTTP ${res.status}): ${res.text.slice(0, 200)}`);
  }
  const next = tokenState({
    access_token: res.body.access_token ?? state.accessToken,
    refresh_token: res.body.refresh_token ?? state.refreshToken,
    expires_in: res.body.expires_in,
  });
  saveState(next);
  writeCredential(next.accessToken);
  console.error(`[oauth-relay ${name}] token refreshed, valid until ${new Date(next.expiresAt).toISOString()}`);
  return next;
}

async function ensureFresh() {
  const state = loadState();
  if (!state) throw new Error("LOGIN_REQUIRED");
  if (Date.now() + REFRESH_SKEW_MS >= state.expiresAt) return refresh(state);
  writeCredential(state.accessToken);
  return state;
}

async function serve() {
  console.log(`oauth-relay listening (${name}) → credential ${CRED_KEY}`);
  for (;;) {
    try {
      const state = await ensureFresh();
      const wait = Math.max(15_000, state.expiresAt - Date.now() - REFRESH_SKEW_MS);
      await sleep(wait);
    } catch (err) {
      if (err.message === "LOGIN_REQUIRED") console.log(`  NOTE:    not logged in yet — run: node oauth-relay.mjs ${name} login`);
      else console.error(`[oauth-relay ${name}] ${err.message}`);
      await sleep(15_000);
    }
  }
}

try {
  if (command === "login") await login();
  else if (command === "status") {
    const state = loadState();
    if (!state) console.log("Not logged in.");
    else {
      const min = Math.round((state.expiresAt - Date.now()) / 60000);
      console.log(`Logged in. Access token ${min > 0 ? `valid for ~${min} min` : "expiring/expired (auto-refreshes)"}.`);
      console.log(`State file: ${STATE_FILE}`);
    }
  } else if (command === "logout") {
    clearState();
    removeCredential();
    console.log("Tokens forgotten.");
  } else if (command === "serve") await serve();
  else {
    console.error(`Unknown command: ${command}`);
    process.exit(2);
  }
} catch (err) {
  console.error(`[oauth-relay ${name}] ${err.message}`);
  process.exit(1);
}
