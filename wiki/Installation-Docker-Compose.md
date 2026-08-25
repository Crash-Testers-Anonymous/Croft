# Installation: Docker Compose

## Prerequisites

- Docker + Docker Compose v2 (`docker compose version`)
- Node.js 24+ and npm, only if you're developing outside containers

## 1. Clone and generate secrets

```bash
git clone <your fork/clone of the repo>
cd streamerbots
cp .env.example .env
```

Every self-hosted install uses its own values here — none of these are
shared across installs, and nothing platform-specific is baked into the
image. Generate the required secrets:

```bash
# 32-byte key, AES-256-GCM encryption for every stored credential
# (OAuth tokens, integration secrets, TikTok session cookie)
openssl rand -base64 32   # -> SECRETS_KEY

# Bearer token every service's internal REST API requires
openssl rand -base64 32   # -> SERVICE_TOKEN

# Token for core's Streamer.bot-v0.2-compatible WebSocket server
openssl rand -base64 32   # -> CORE_WS_TOKEN

# Encrypts the dashboard's session cookie
openssl rand -base64 32   # -> DASHBOARD_SESSION_SECRET
```

Paste each into `.env`. Everything else in `.env.example` is optional or has
a working default — leave it blank until you need it. See
[Environment Variables](Environment-Variables) for the full list.

`NODE_ENV=production` (the default) refuses to boot any service until
`SECRETS_KEY`, `SERVICE_TOKEN`, and `CORE_WS_TOKEN` are all set. Set
`NODE_ENV=development` if you want to defer that during early local hacking.

## 2. Run it

Every service builds from source via `build:` in `docker-compose.yml` —
there's no dependency on a prebuilt/pushed image, so a plain `docker compose
up --build` (or the `make` targets below) works for anyone who clones the
repo, with no registry access required.

**Local development** (hot reload, source mounted into the containers):

```bash
make dev
```

This runs `docker-compose.yml` + `docker-compose.dev.yml`, which overrides
each app service to build only through the Dockerfile's `build` stage and
run `tsx watch` against your local `packages/*` instead of the compiled
`dist/`. Edit source, the running service picks it up.

**Production-shaped stack** (compiled `dist/`, no source mounts):

```bash
make up
```

Both bring up `postgres`, `redis`, and all eleven app services (`core`,
`twitch`, `youtube`, `tiktok`, `kick`, `integrations`, `tts`, `ai`,
`overlays`, `public-api`, `dashboard`).

Migrations are **not** run automatically on container boot — run them once
after Postgres is up:

```bash
make up
make db-migrate
```

Dashboard is at `http://localhost:3000`. Everything else binds to
`127.0.0.1` only (not reachable from your LAN) except `dashboard` and
`public-api`, which are meant to be reachable — see the port-binding
comments in `docker-compose.yml` if you need to change that.

```bash
make logs   # tail all services
make ps     # status
make down   # stop (add -v via `make clean` to also drop volumes)
```

## 3. First-run: create your admin login

Visit `http://localhost:3000`. With no accounts yet, the first visit creates
the initial login as the sole **owner** — the only role that can manage
other users (see below). Optional SSO — Twitch, YouTube (both reuse whatever
OAuth app you configure on the Platforms page — see
[Connecting Twitch](Connecting-Twitch)/[Connecting YouTube](Connecting-YouTube)),
and generic OIDC SSO (`REALM_URL`/`CLIENT_ID`/
`CLIENT_SECRET` in `.env` — works with any standards-compliant OIDC
provider: Keycloak, Authentik, Auth0, Okta, Zitadel, etc.) — layers on top
of local auth, it doesn't replace it.

### Adding mods/editors — the Users page

Once an owner exists, the owner-only **Users** page (`/users`, appears in the
sidebar automatically for the owner) lets you:

- Create additional local username/password accounts at a chosen role.
- Promote/demote any non-owner account's role (there's exactly one owner per
  install, enforced at the database level — you can't create or promote a
  second one).
- Toggle whether a never-seen Twitch/YouTube identity is allowed to
  auto-create a new account by signing in (default **on**). OIDC SSO has no
  such toggle — it's assumed to be a trusted IdP you already control access
  to directly via its own client/realm configuration.

Roles, most→least privileged:

| Role | Access |
|---|---|
| `owner` | Everything, including the Users page itself. Exactly one per install. |
| `editor` | Full configuration access — Actions, Integrations, Overlays, TTS/SFX, AI Personas, Platforms, Plugins, Variables. No Users or Settings pages. |
| `mod` | Day-to-day chat ops only — Commands, Rewards Store, Loyalty, Counters. Everything else is read-only. |
| `viewer` | Read-only across the board. |
| `noaccess` | Signed in, but sees a "pending approval" screen instead of the dashboard. This is the default for any account auto-created by a new Twitch/YouTube/OIDC login — an owner has to promote it on the Users page before that person can do anything. |

Next: [Connecting Twitch](Connecting-Twitch), [Connecting YouTube](Connecting-YouTube),
[Connecting TikTok](Connecting-TikTok), or [Integrations](Integrations).
