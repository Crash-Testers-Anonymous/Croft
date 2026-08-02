# dashboard

The `dashboard` service — Next.js (App Router) web UI for configuring and managing the whole
stack: actions, platform connections, integrations, overlays, rewards, loyalty, TTS/personas,
analytics, and settings.

Auth is local (username/password) plus three optional SSO methods, all simultaneous: Twitch and
YouTube OAuth reuse whatever BYO OAuth app is already configured on the Platforms page; OIDC
single sign-on (works with any standards-compliant provider — Keycloak, Authentik, Auth0, Okta,
Zitadel, etc.) is configured separately via `REALM_URL`/`CLIENT_ID`/`CLIENT_SECRET`.
The first successful login (any method) creates the initial dashboard owner account; every method
after that links onto that same account rather than creating a second one — this is a
single-owner install, not multi-tenant.

Twitch/YouTube login only authenticates the specific identity connected as the `role='streamer'`
platform account (matched against `platform_accounts.external_user_id`) — completing OAuth as
some other Twitch/YouTube account is rejected, not auto-provisioned. OIDC login trusts
whatever identity your configured IdP vouches for, since that IdP is itself
admin-controlled.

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

### Trust boundary: `SERVICE_TOKEN`

Every service's internal HTTP API (`core`, `tts`, `integrations`, ...) is gated by a single
shared `SERVICE_TOKEN` bearer token (see `packages/shared/src/http-auth.ts`), and `dashboard`
presents that same token when it calls them. This is a deliberate simplification for a
self-hosted, single-tenant install, not an oversight: there is one trust domain (this install's
own backend services), so one shared secret is enough. It does mean the token is an
all-or-nothing credential — anyone who obtains it can call any internal service API as
`dashboard` (or as any other service) can. Treat `SERVICE_TOKEN` with the same care as
`SECRETS_KEY`/`DATABASE_URL`: never log it, never commit it, and rotate it (redeploy every
service with the new value) if it's ever exposed. Comparisons against the presented token are
constant-time (`constantTimeEqual` in `packages/shared/src/http-auth.ts`, built on
`node:crypto`'s `timingSafeEqual`) to avoid a timing side-channel; every service's incoming
check uses it, directly or via an equivalent `timingSafeEqual` comparison
(`packages/integrations/src/auth.ts`).

## Build

```bash
npm run build --workspace @streamtool/dashboard
```

Docker image builds from the repo root: `docker build -f packages/dashboard/Dockerfile .`
