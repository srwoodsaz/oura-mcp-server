// Oura Cloud API v2 client.
//
// Auth supported (in priority order):
//   1. OAuth2 refresh token  -> OURA_CLIENT_ID + OURA_CLIENT_SECRET + OURA_REFRESH_TOKEN
//      (access tokens are fetched + cached + auto-refreshed; survives unattended for daily syncs)
//   2. Static access token   -> OURA_TOKEN
//      (a legacy Personal Access Token, or any valid access token; used verbatim as a Bearer)
//
// Oura rotates the refresh token on every refresh and invalidates the previous
// one immediately, so the rotated value is persisted via ./token-store.js. See
// that file for why an ephemeral filesystem breaks this.

import {
  checkTokenStoreWritable,
  readStoredToken,
  tokenStorePath,
  writeStoredToken,
} from "./token-store.js";

const TOKEN_URL = "https://api.ouraring.com/oauth/token";

function baseUrl(): string {
  return process.env.OURA_USE_SANDBOX === "true"
    ? "https://api.ouraring.com/v2/sandbox/usercollection"
    : "https://api.ouraring.com/v2/usercollection";
}

interface CachedToken {
  accessToken: string;
  expiresAt: number; // epoch ms
}

interface RefreshResult {
  access_token: string;
  expires_in?: number;
  refresh_token?: string;
}

let cached: CachedToken | null = null;
// Coalesces concurrent refreshes. Two parallel refreshes would rotate twice, and
// the loser's token would already be invalid by the time it was stored.
let inFlight: Promise<string> | null = null;

type RefreshAttempt =
  | { ok: true; json: RefreshResult }
  | { ok: false; status: number; body: string };

async function requestRefresh(
  refreshToken: string,
  clientId: string,
  clientSecret: string
): Promise<RefreshAttempt> {
  const res = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: refreshToken,
      client_id: clientId,
      client_secret: clientSecret,
    }),
  });
  if (!res.ok) {
    return { ok: false, status: res.status, body: await res.text() };
  }
  return { ok: true, json: (await res.json()) as RefreshResult };
}

/** A rejected credential, as opposed to a transient server or network fault. */
function isRejection(status: number): boolean {
  return status === 400 || status === 401 || status === 403;
}

function lockoutError(status: number, body: string): Error {
  return new Error(
    `Oura refresh token REJECTED (HTTP ${status}). ` +
      `Remedy: re-run "node get-token.mjs" locally to authorize again, then set the ` +
      `OURA_REFRESH_TOKEN environment variable on this service to the token it prints, ` +
      `and restart. ` +
      `Oura invalidates each refresh token as soon as it is used, so this happens when the ` +
      `rotated token was not persisted: check that a writable persistent volume is mounted at ` +
      `the token store path (${tokenStorePath()}, override with OURA_TOKEN_STORE). ` +
      `Oura's response: ${body}`
  );
}

async function refreshAccessToken(
  clientId: string,
  clientSecret: string,
  envToken: string
): Promise<string> {
  const stored = readStoredToken();
  const primary = stored ?? envToken;

  let attempt = await requestRefresh(primary, clientId, clientSecret);

  // The stored token is spent or revoked. The documented remedy is to re-run
  // get-token.mjs and update OURA_REFRESH_TOKEN, so a fresh env value has to be
  // able to win over the stale file. Without this fallback, following that
  // remedy would change nothing and the operator would stay locked out.
  if (!attempt.ok && isRejection(attempt.status) && stored !== null && stored !== envToken) {
    console.error(
      `[oura] Stored refresh token was rejected (HTTP ${attempt.status}); ` +
        `retrying with OURA_REFRESH_TOKEN from the environment.`
    );
    attempt = await requestRefresh(envToken, clientId, clientSecret);
  }

  if (!attempt.ok) {
    if (isRejection(attempt.status)) throw lockoutError(attempt.status, attempt.body);
    throw new Error(
      `Oura token refresh failed (HTTP ${attempt.status}). This looks transient; retry shortly. ` +
        `Oura's response: ${attempt.body}`
    );
  }

  const { json } = attempt;

  // Persist the rotation before anything else can consume it.
  if (json.refresh_token && json.refresh_token !== primary) {
    writeStoredToken(json.refresh_token);
  }

  cached = {
    accessToken: json.access_token,
    expiresAt: Date.now() + (json.expires_in ?? 86400) * 1000,
  };
  return cached.accessToken;
}

async function getAccessToken(): Promise<string> {
  const staticToken = process.env.OURA_TOKEN;
  const clientId = process.env.OURA_CLIENT_ID;
  const clientSecret = process.env.OURA_CLIENT_SECRET;
  const refreshToken = process.env.OURA_REFRESH_TOKEN;

  // OAuth2 path takes precedence when fully configured.
  if (clientId && clientSecret && refreshToken) {
    if (cached && cached.expiresAt > Date.now() + 60_000) {
      return cached.accessToken;
    }
    if (!inFlight) {
      inFlight = refreshAccessToken(clientId, clientSecret, refreshToken).finally(() => {
        inFlight = null;
      });
    }
    return inFlight;
  }

  if (staticToken) return staticToken;

  throw new Error(
    "No Oura credentials configured. Set either OURA_TOKEN (static access token) or OURA_CLIENT_ID + OURA_CLIENT_SECRET + OURA_REFRESH_TOKEN (OAuth2)."
  );
}

/**
 * Boot-time diagnostics. Warns loudly when OAuth2 is configured but rotated
 * tokens cannot be persisted, which otherwise stays invisible until a restart
 * weeks later locks the server out.
 */
export function checkAuthConfig(): void {
  const usingOAuth =
    !!process.env.OURA_CLIENT_ID &&
    !!process.env.OURA_CLIENT_SECRET &&
    !!process.env.OURA_REFRESH_TOKEN;
  if (!usingOAuth) return;

  if (checkTokenStoreWritable()) {
    const stored = readStoredToken();
    console.error(
      `[oura] Token store ready at ${tokenStorePath()} ` +
        `(${stored ? "existing token loaded" : "empty, will seed from OURA_REFRESH_TOKEN"}).`
    );
  }
}

export interface OuraResponse {
  data: unknown[];
  next_token?: string | null;
}

/**
 * GET an Oura usercollection endpoint, following pagination via next_token
 * up to maxPages so callers receive a complete set for the requested range.
 */
export async function ouraGet(
  path: string,
  params: Record<string, string | undefined>,
  maxPages = 10
): Promise<OuraResponse> {
  const token = await getAccessToken();
  const collected: unknown[] = [];
  let nextToken: string | null | undefined = undefined;
  let pages = 0;

  do {
    const url = new URL(`${baseUrl()}/${path}`);
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== "") url.searchParams.set(k, v);
    }
    if (nextToken) url.searchParams.set("next_token", nextToken);

    const res = await fetch(url.toString(), {
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
    });

    if (res.status === 401) {
      cached = null;
      throw new Error(
        "Oura returned 401 Unauthorized. The access token is invalid or expired. If using OAuth2, the refresh may have failed; if using a static OURA_TOKEN, it may have been deprecated/revoked."
      );
    }
    if (res.status === 429) {
      throw new Error("Oura rate limit hit (429). Wait a moment and retry, or narrow the date range.");
    }
    if (!res.ok) {
      const text = await res.text();
      throw new Error(`Oura API error on '${path}' (${res.status}): ${text}`);
    }

    const json = (await res.json()) as OuraResponse;
    if (Array.isArray(json.data)) collected.push(...json.data);
    nextToken = json.next_token ?? null;
    pages += 1;
  } while (nextToken && pages < maxPages);

  return { data: collected, next_token: nextToken };
}
