// Oura Cloud API v2 client.
//
// Auth supported (in priority order):
//   1. OAuth2 refresh token  -> OURA_CLIENT_ID + OURA_CLIENT_SECRET + OURA_REFRESH_TOKEN
//      (access tokens are fetched + cached + auto-refreshed; survives unattended for daily syncs)
//   2. Static access token   -> OURA_TOKEN
//      (a legacy Personal Access Token, or any valid access token; used verbatim as a Bearer)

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

let cached: CachedToken | null = null;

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
    const body = new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: refreshToken,
      client_id: clientId,
      client_secret: clientSecret,
    });
    const res = await fetch(TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body,
    });
    if (!res.ok) {
      const text = await res.text();
      throw new Error(
        `OAuth refresh failed (${res.status}). The refresh token may be expired or revoked — re-run the one-time authorization to get a new OURA_REFRESH_TOKEN. Details: ${text}`
      );
    }
    const json = (await res.json()) as {
      access_token: string;
      expires_in?: number;
      refresh_token?: string;
    };
    cached = {
      accessToken: json.access_token,
      expiresAt: Date.now() + (json.expires_in ?? 86400) * 1000,
    };
    return cached.accessToken;
  }

  if (staticToken) return staticToken;

  throw new Error(
    "No Oura credentials configured. Set either OURA_TOKEN (static access token) or OURA_CLIENT_ID + OURA_CLIENT_SECRET + OURA_REFRESH_TOKEN (OAuth2)."
  );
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
