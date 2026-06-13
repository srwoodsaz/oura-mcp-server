#!/usr/bin/env node
// One-time helper to get your OURA_REFRESH_TOKEN.
//
// Prereq: register an app at https://cloud.ouraring.com/oauth/applications
//   - Set the Redirect URI to exactly:  http://localhost:8080/callback
//   - Copy the Client ID and Client Secret.
//
// Run:
//   OURA_CLIENT_ID=xxx OURA_CLIENT_SECRET=yyy node get-token.mjs
//
// It opens (or prints) an authorize URL. Approve in your browser, and this
// script prints the refresh token to paste into your server's env vars.

import http from "node:http";
import { spawn } from "node:child_process";

const CLIENT_ID = process.env.OURA_CLIENT_ID;
const CLIENT_SECRET = process.env.OURA_CLIENT_SECRET;
const REDIRECT = "http://localhost:8080/callback";
const SCOPES = "personal daily heartrate spo2 workout session";

if (!CLIENT_ID || !CLIENT_SECRET) {
  console.error("Set OURA_CLIENT_ID and OURA_CLIENT_SECRET first.");
  process.exit(1);
}

const state = Math.random().toString(36).slice(2);
const authUrl =
  "https://cloud.ouraring.com/oauth/authorize?" +
  new URLSearchParams({
    response_type: "code",
    client_id: CLIENT_ID,
    redirect_uri: REDIRECT,
    scope: SCOPES,
    state,
  }).toString();

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost:8080");
  if (url.pathname !== "/callback") {
    res.writeHead(404).end();
    return;
  }
  const code = url.searchParams.get("code");
  if (!code) {
    res.writeHead(400).end("No code in callback.");
    return;
  }
  try {
    const tokenRes = await fetch("https://api.ouraring.com/oauth/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        redirect_uri: REDIRECT,
        client_id: CLIENT_ID,
        client_secret: CLIENT_SECRET,
      }),
    });
    const json = await tokenRes.json();
    if (!tokenRes.ok) throw new Error(JSON.stringify(json));
    res.writeHead(200, { "Content-Type": "text/plain" });
    res.end("Success! Check your terminal for the refresh token. You can close this tab.");
    console.log("\n==============================================");
    console.log("OURA_REFRESH_TOKEN=" + json.refresh_token);
    console.log("==============================================\n");
    console.log("Paste that into your server's environment variables (with OURA_CLIENT_ID and OURA_CLIENT_SECRET).");
    server.close();
    process.exit(0);
  } catch (e) {
    res.writeHead(500).end("Token exchange failed: " + e.message);
    console.error("Token exchange failed:", e.message);
    server.close();
    process.exit(1);
  }
});

server.listen(8080, () => {
  console.log("\nOpen this URL in your browser to authorize:\n");
  console.log(authUrl + "\n");
  const opener =
    process.platform === "darwin" ? "open" : process.platform === "win32" ? "start" : "xdg-open";
  try {
    spawn(opener, [authUrl], { stdio: "ignore", detached: true, shell: process.platform === "win32" });
  } catch {
    /* ignore — user can copy the URL manually */
  }
});
