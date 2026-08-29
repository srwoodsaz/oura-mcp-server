# Oura MCP Server

A small remote MCP server that lets **Claude and ChatGPT pull your Oura Ring data** (sleep, readiness, activity, heart rate, SpO2, stress) live, on demand. Your ring already syncs to Oura's cloud through the phone app — this reads from that cloud API, so there's nothing to install on your phone.

## Tools exposed

| Tool | What it returns |
|------|-----------------|
| `oura_get_daily_summary` | Sleep + readiness + activity + SpO2 + stress for a date range, in one call |
| `oura_get_daily_sleep` | Nightly sleep score + contributors |
| `oura_get_daily_readiness` | Readiness score + recovery contributors (best recovery signal) |
| `oura_get_daily_activity` | Activity score, steps, calories, MET minutes |
| `oura_get_sleep_periods` | Detailed sessions: stages, HR, HRV, breathing |
| `oura_get_heart_rate` | Time-series heart-rate samples |
| `oura_get_daily_spo2` | Blood oxygen % during sleep |
| `oura_get_daily_stress` | Daytime stress + recovery time |
| `oura_get_personal_info` | Profile (age, sex, height, weight) |

All accept `start_date` / `end_date` as `today`, `yesterday`, or `YYYY-MM-DD`.

---

## Setup (about 15 minutes, once)

### 1. Get Oura OAuth credentials
Oura phased out Personal Access Tokens (Dec 2025), so use OAuth2 — it also lets the server refresh itself so daily pulls keep working unattended.

1. Go to **https://cloud.ouraring.com/oauth/applications** and create an application.
2. Set the **Redirect URI** to exactly `http://localhost:8080/callback`.
3. Copy the **Client ID** and **Client Secret**.

### 2. Get your refresh token (one time)
On your computer (Node 20+):
```bash
npm install
OURA_CLIENT_ID=xxx OURA_CLIENT_SECRET=yyy node get-token.mjs
```
Approve in the browser window that opens. The terminal prints `OURA_REFRESH_TOKEN=...`. Save it.

> Just testing? Skip steps 1–2 and set `OURA_USE_SANDBOX=true` to use Oura's sample data.

### 3. Pick an MCP secret
Generate a long random string (e.g. `openssl rand -hex 24`). This protects your endpoint and becomes part of the URL.

### 4. Deploy (always-on cloud)

> **The host needs a persistent disk.** Oura invalidates each refresh token the moment it is
> used and issues a replacement, so the server writes the rotated token back to a file. If that
> file lives on an ephemeral filesystem it is wiped on every restart, and the next boot
> authenticates with a token Oura has already killed. See [Token persistence](#token-persistence).

Push this folder to a GitHub repo, then use a host that offers a persistent volume. Set these
environment variables on the host:

| Variable | Required | Purpose |
|----------|----------|---------|
| `MCP_SECRET` | yes | Long random string protecting the endpoint; becomes part of the connector URL |
| `OURA_CLIENT_ID` | yes | From your Oura OAuth application |
| `OURA_CLIENT_SECRET` | yes | From your Oura OAuth application |
| `OURA_REFRESH_TOKEN` | yes | Seed token from `get-token.mjs`; used only until the store has one |
| `OURA_TOKEN_STORE` | no | Where the rotated token is kept. Defaults to `/data/oura-refresh-token` |

**Railway** (recommended, no cold starts). A `railway.json` is included:

1. New Project → Deploy from GitHub repo.
2. Add a volume mounted at `/data`, which is where `OURA_TOKEN_STORE` defaults to.
   Volumes cannot be declared in `railway.json`, so do this in the dashboard
   (Service → Settings → Volumes) or with the CLI:
   ```bash
   railway volume add --service oura-mcp-server --mount-path /data
   ```
3. Add the environment variables from the table above.

**Other hosts**: a `Dockerfile` is included for Fly.io and similar. Mount a volume at `/data`, or
point `OURA_TOKEN_STORE` at wherever your persistent disk is mounted.

**Render**: the included `render.yaml` targets Render's `starter` plan. Do not use Render's free
tier, whose filesystem is wiped on the very restarts this needs to survive. On a paid instance,
attach a disk and set `OURA_TOKEN_STORE` to a path on it.

#### Token persistence
On first boot the store is empty, so the server authenticates with `OURA_REFRESH_TOKEN` and
immediately writes the rotated replacement to `OURA_TOKEN_STORE`. Every later boot reads that
file, so the original env value is expected to be dead and that is fine. Writes go to a temp file
and are renamed into place, so a crash mid-write cannot truncate the token.

If the store is unwritable the server logs a loud warning at boot and keeps running on its current
access token, which will work until the next restart. Fix the volume rather than ignoring it.

To recover from a lost or corrupted store: re-run `node get-token.mjs`, set the new
`OURA_REFRESH_TOKEN` on the service, and restart. A stored token that Oura rejects is
automatically retried against the env var, so this path works without clearing the file by hand.

Your connector URL is:
```
https://<your-deployed-host>/mcp/<MCP_SECRET>
```
Confirm it's live: visiting `https://<your-deployed-host>/health` should return `{"status":"healthy"}`.

---

## Connect the AI apps

### Claude (Pro, Max, Team, or Enterprise)
Settings → **Connectors** → **Add custom connector** → paste the URL above → save. Start a chat and ask: *"What was my Oura readiness this week?"*

### ChatGPT (Plus, Pro, Business, Enterprise, or Edu)
Settings → **Connectors / Apps** → enable **Developer mode** → **Add custom connector** → paste the URL → save. (ChatGPT only supports remote HTTPS MCP servers, which this is.)

Both clients connect from the cloud, so the server must be publicly reachable over HTTPS (any of the hosts above provide that automatically).

---

## Daily use — example prompts
- "Give me my Oura daily summary for today."
- "How has my sleep score trended over the last 14 days?"
- "Compare my readiness on days I hit my activity target vs days I didn't."
- "What was my average resting heart rate and HRV this week?"

## Local run (for testing)
```bash
npm install && npm run build
MCP_SECRET=test OURA_USE_SANDBOX=true OURA_CLIENT_ID=x OURA_CLIENT_SECRET=x OURA_REFRESH_TOKEN=x npm start
# POST http://localhost:3000/mcp/test
```

## Notes
- Read-only: the server never writes to your Oura account.
- If pulls start failing with a 401, your refresh token was likely revoked. Re-run `get-token.mjs` and update `OURA_REFRESH_TOKEN`.
- If the logs say `Oura refresh token REJECTED`, the rotated token was not persisted. Check that the volume is mounted at `OURA_TOKEN_STORE` before reaching for a new token.
- Keep `MCP_SECRET` private; anyone with the full URL can read your data.
