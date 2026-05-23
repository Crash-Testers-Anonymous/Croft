# dashboard

The `dashboard` service — Next.js (App Router) web UI for configuring and managing the whole
stack: actions, platform connections, integrations, overlays, rewards, loyalty, TTS/personas,
analytics, and settings.

Auth is local (username/password) plus three optional SSO methods, all simultaneous: Twitch and
YouTube OAuth reuse whatever BYO OAuth app is already configured on the Platforms page; Keycloak
OIDC is configured separately via `KEYCLOAK_REALM_URL`/`KEYCLOAK_CLIENT_ID`/`KEYCLOAK_CLIENT_SECRET`.
The first visit with no account yet creates the initial local admin login.

Most pages talk to `core`'s REST API (`CORE_URL`); a few (Overlays, TTS/SFX) talk directly to
those services since they own their own HTTP APIs. Data with no owning service yet (personas,
platform accounts, rewards store, integrations config) is read/written directly via
`@streamtool/db`.

## Development

From the repo root:

```bash
npm run dev --workspace @streamtool/dashboard
```

Requires `DATABASE_URL`, `DASHBOARD_SESSION_SECRET` (32+ chars), and `SECRETS_KEY` set — see
`.env.example` at the repo root. `SERVICE_TOKEN` is required once `core` enforces it.

## Build

```bash
npm run build --workspace @streamtool/dashboard
```

Docker image builds from the repo root: `docker build -f packages/dashboard/Dockerfile .`
