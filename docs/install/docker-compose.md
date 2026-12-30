# Installation: Docker Compose

## Prerequisites

- Docker + Docker Compose v2 (`docker compose version`)
- Node.js 24+ and npm, only if you're developing outside containers

## 1. Clone and generate secrets

```bash
git clone <your fork/clone of the repo>
cd Croft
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

# Token overlay browser sources and overlay write routes require
# (hex, because it goes into the overlay URLs)
openssl rand -hex 32      # -> OVERLAYS_TOKEN

# Signs the viewer session cookie of public-api
openssl rand -base64 32   # -> PUBLIC_API_SESSION_SECRET
```

Paste each into `.env`. Everything else in `.env.example` is optional or has
a working default — leave it blank until you need it. See
[Environment Variables](environment-variables.md) for the full list.

All six are required: `docker compose` stops with an error while one of them
is blank, also with `NODE_ENV=development`.

## 2. Run it

**To use it**, with the released images:

```bash
make up
```

This downloads the newest release, now and each time you run it again. To stay on
one version, set `CROFT_VERSION=v0.14.0` (any
[release](https://github.com/Crash-Testers-Anonymous/Croft/releases)) in `.env`
and check out the same tag with `git checkout`. The images run on Intel and AMD
(`amd64`) and on 64-bit ARM (`arm64`), such as Macs with an Apple chip. A Raspberry
Pi with a 64-bit system should work too, but nobody has tried it yet. Versions before v0.15.0 are for `amd64` only.

**To change it** (hot reload, source mounted into the containers):

```bash
make dev
```

This runs `docker-compose.yml` + `docker-compose.dev.yml`, which overrides
the app services to build only through the Dockerfile's `build` stage and
run `tsx watch` against your local `packages/*` instead of the compiled
`dist/`. Edit source, the running service picks it up. `kick` and
`dashboard` have no override and run their compiled build. `make dev` stays
in the foreground; `make dev-down` removes the containers.

**To run your own changes** like the released images (compiled `dist/`, no source
mounts):

```bash
make up-build
```

All of them bring up `postgres`, `redis`, `alloy` (a telemetry collector, idle
unless you turn on [observability](environment-variables.md#observability)),
and all eleven app services (`core`, `twitch`, `youtube`, `tiktok`, `kick`,
`integrations`, `tts`, `ai`, `overlays`, `public-api`, `dashboard`).

`core` applies the database migrations every time it starts, and the other
services wait until that is done. To run them by hand:

```bash
make db-migrate
```

The dashboard is at `http://localhost:3000`, and so are the overlays and the viewers' pages: it
passes them on, so one address (or one name in your reverse proxy, WebSockets included) is
enough. Everything else binds to
`127.0.0.1` only (not reachable from your LAN) except `dashboard` and
`public-api`, which are meant to be reachable — see the port-binding
comments in `docker-compose.yml` if you need to change that. `postgres` and
`redis` publish no port at all.

```bash
make logs   # tail all services
make ps     # status
make down   # stop
make clean  # stop, delete ALL data volumes, and delete dist/ and node_modules/
```

## 3. First-run: create your admin login

Visit `http://localhost:3000`. With no accounts yet, the first visit creates
the initial login as the sole **owner** — the only role that can manage
other users (see below). Passwords need at least 8 characters. Optional SSO —
Twitch, YouTube (both reuse whatever OAuth app you configure on the Platforms
page, and need their own redirect URI there — see
[Connecting Twitch](../connect/twitch.md)/[Connecting YouTube](../connect/youtube.md)),
and generic OIDC SSO (`REALM_URL`/`CLIENT_ID`/
`CLIENT_SECRET` in `.env` — works with any standards-compliant OIDC
provider: Keycloak, Authentik, Auth0, Okta, Zitadel, etc.; register
`<your dashboard origin>/api/auth/oidc/callback` as its redirect URI) —
layers on top of local auth, it doesn't replace it.

For an OIDC-only install, set `LOCAL_LOGIN_ENABLED=false` in `.env`: no
password form, and the first SSO login becomes the owner.

### Adding mods/editors — the Users page

Once an owner exists, the owner-only **Users** page (`/users`, appears in the
sidebar automatically for the owner) lets you:

- Create additional local username/password accounts at a chosen role.
- Promote/demote any non-owner account's role (there's exactly one owner per
  install, enforced at the database level — you can't create or promote a
  second one).
- Remove any non-owner account.
- Toggle whether a never-seen Twitch/YouTube identity is allowed to
  auto-create a new account by signing in (default **on**). OIDC SSO has no
  such toggle — it's assumed to be a trusted IdP you already control access
  to directly via its own client/realm configuration.

The broadcaster (the Twitch account connected on the Platforms page) signs in to
the owner account. Only the owner can connect a different Twitch account there;
an editor can reconnect the same one.

A new Twitch login of one of the channel's mods gets `mod`, without waiting for
approval. Croft asks Twitch only when it makes the account: someone who stops
being a mod keeps the role until the owner changes it, and an account that
already exists keeps the role it has.

Roles, most→least privileged:

| Role | Access |
|---|---|
| `owner` | Everything, including the Users page itself. Exactly one per install. |
| `editor` | Everything except the Users and Settings pages. Raw OBS requests in an action can only be added by the owner. |
| `mod` | Day-to-day chat ops only — Commands, Rewards Store, Loyalty, Counters, Auto-Moderation, Game Queue, Check-in & Ranks, Highlight & Q&A, Chat Badges, Screen Toys; starting and stopping the Subathon, Raid Out, Panic Button, Temporary VIP; pausing Game Effects. Other pages are read-only or not open to them. |
| `viewer` | Read-only. Run History and some configuration pages (Overlays, Alerts, Captions, ...) are not open to them. |
| `noaccess` | Signed in, but sees a "pending approval" screen instead of the dashboard. This is the default for an account auto-created by a new YouTube/OIDC login, or by a Twitch login of someone who is not one of the channel's mods — an owner has to promote it on the Users page before that person can do anything. |

Next: [Connecting Twitch](../connect/twitch.md), [Connecting YouTube](../connect/youtube.md),
[Connecting Kick](../connect/kick.md), [Connecting TikTok](../connect/tiktok.md),
or [Integrations](../features/integrations.md).
