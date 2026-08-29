// Durable storage for the OAuth2 refresh token.
//
// Oura rotates the refresh token on every use and invalidates the previous one
// immediately, so the value in OURA_REFRESH_TOKEN is spent the first time the
// server refreshes. Unless the replacement is persisted somewhere that outlives
// the process, the next restart authenticates with a dead token and the server
// is locked out until someone re-runs get-token.mjs by hand.
//
// The store is a single file containing the current refresh token. Point
// OURA_TOKEN_STORE at a path on a persistent volume; on an ephemeral
// filesystem this file vanishes on restart and the lockout returns.

import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/** Railway mounts volumes at /data by convention; override for other hosts. */
export const DEFAULT_TOKEN_STORE = "/data/oura-refresh-token";

export function tokenStorePath(): string {
  return process.env.OURA_TOKEN_STORE || DEFAULT_TOKEN_STORE;
}

/** The persisted refresh token, or null if nothing has been stored yet. */
export function readStoredToken(): string | null {
  try {
    const raw = readFileSync(tokenStorePath(), "utf8").trim();
    return raw.length > 0 ? raw : null;
  } catch {
    // Missing file is the normal first-run case.
    return null;
  }
}

/**
 * Persist a rotated refresh token.
 *
 * Writes to a sibling temp file and renames over the target, so a crash or a
 * full disk mid-write leaves the previous token intact rather than truncating
 * it to something unusable. Returns false (and logs) on failure instead of
 * throwing: the caller already holds a valid access token, and taking the
 * request down helps nobody.
 */
export function writeStoredToken(token: string): boolean {
  const target = tokenStorePath();
  const tmp = `${target}.tmp`;
  try {
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(tmp, token, { encoding: "utf8", mode: 0o600 });
    renameSync(tmp, target);
    return true;
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error(
      `[oura] WARNING: could not persist the rotated refresh token to ${target}: ${msg}\n` +
        `[oura] The current access token still works, but this instance will FAIL on restart.\n` +
        `[oura] Check that a writable persistent volume is mounted at ${dirname(target)}, ` +
        `or set OURA_TOKEN_STORE to a writable path on one.`
    );
    try {
      unlinkSync(tmp);
    } catch {
      // Nothing useful to do if the temp file cannot be cleaned up.
    }
    return false;
  }
}

/**
 * Verify at boot that the store is writable, so a misconfigured volume is loud
 * immediately rather than 30 days later when the access token expires.
 */
export function checkTokenStoreWritable(): boolean {
  const target = tokenStorePath();
  const probe = `${target}.probe`;
  try {
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(probe, "ok", { encoding: "utf8", mode: 0o600 });
    unlinkSync(probe);
    return true;
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error(
      `[oura] WARNING: token store ${target} is NOT writable: ${msg}\n` +
        `[oura] Refresh-token rotation cannot be persisted. This server will authenticate now ` +
        `but LOCK ITSELF OUT on the next restart.\n` +
        `[oura] Mount a persistent volume at ${dirname(target)}, or set OURA_TOKEN_STORE.`
    );
    return false;
  }
}
