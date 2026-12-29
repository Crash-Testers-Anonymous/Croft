# Setup guide

End-to-end guide for standing up a self-hosted streamtool install: local
development, a production-shaped Docker Compose stack, and a Kubernetes/Helm
deployment — plus how to connect Twitch, YouTube, TikTok, and the
integrations. See the root [README](../README.md) for the architecture
overview; this doc is the "how do I actually get this running" companion.

## Contents

- [Prerequisites](#prerequisites)
- [1. Clone and generate secrets](#1-clone-and-generate-secrets)
- [2. Run it — Docker Compose](#2-run-it--docker-compose)
- [3. First-run: create your admin login](#3-first-run-create-your-admin-login)
- [4. Connect Twitch](#4-connect-twitch)
- [5. Connect YouTube](#5-connect-youtube)
- [6. Connect TikTok](#6-connect-tiktok)
- [7. Integrations](#7-integrations)
- [8. AI personas (optional)](#8-ai-personas-optional)
- [9. Run it — Kubernetes / Helm](#9-run-it--kubernetes--helm)
- [10. Database migrations](#10-database-migrations)
- [11. Backup & restore](#11-backup--restore)
- [12. Built-in chat commands](#12-built-in-chat-commands)
- [13. Clips & end-credits overlays](#13-clips--end-credits-overlays)
- [14. Auto-moderation](#14-auto-moderation)
- [15. Timers](#15-timers)
- [16. Game queue](#16-game-queue)
- [17. Chat overlay: platform badges, third-party emotes, horizontal layout](#17-chat-overlay-platform-badges-third-party-emotes-horizontal-layout)
- [18. Watch-time loyalty accrual](#18-watch-time-loyalty-accrual)
- [19. Random steps, queues and run history](#19-random-steps-queues-and-run-history)
- [20. OBS actions](#20-obs-actions)
- [21. Mark the moment](#21-mark-the-moment)
- [22. Screen games: catching, drop/plinko, stream avatars](#22-screen-games-catching-dropplinko-stream-avatars)
- [23. Points games and the prize wheel](#23-points-games-and-the-prize-wheel)
- [24. Raid out, ad breaks, panic button, temporary VIP](#24-raid-out-ad-breaks-panic-button-temporary-vip)
- [25. Alerts, emote effects and shoutout card](#25-alerts-emote-effects-and-shoutout-card)
- [26. Subathon, goals, event list, labels and stream screens](#26-subathon-goals-event-list-labels-and-stream-screens)
- [27. Highlight, Q&A, chat badges and screen toys](#27-highlight-qa-chat-badges-and-screen-toys)
- [28. Live captions and chat translation](#28-live-captions-and-chat-translation)
- [29. Room lights (Home Assistant)](#29-room-lights-home-assistant)
- [30. Now playing](#30-now-playing)
- [31. Game effects](#31-game-effects)
- [32. A website for your viewers](#32-a-website-for-your-viewers)
- [Troubleshooting](#troubleshooting)
- [Viewers: check-in, lurk, ranks and walk-ons](#viewers-check-in-lurk-ranks-and-walk-ons)

## Prerequisites

- Docker + Docker Compose v2 (`docker compose version`)
- Node.js 24+ and npm, only if you're developing outside containers
- For Kubernetes: a cluster, Helm 3, and a container registry you control
  (the chart's default `image.registry` points at the maintainer's private
  registry — you must override it, see [§9](#9-run-it--kubernetes--helm))
- Twitch Developer account, Google Cloud account (YouTube), Kick account
  and/or a TikTok account, depending on which platforms you're connecting

## 1. Clone and generate secrets

```bash
git clone <your fork/clone of the repo>
cd <the folder it was cloned into>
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

# Part of every overlay's browser source URL, and required to change overlays
openssl rand -hex 32      # -> OVERLAYS_TOKEN

# Signs the viewer session cookie of public-api
openssl rand -base64 32   # -> PUBLIC_API_SESSION_SECRET
```

Paste each into `.env`. Everything else in `.env.example` is optional or has
a working default — leave it blank until you need it (AI provider, OIDC
SSO, public-api's viewer login).

Docker Compose refuses to start until all six are set. Outside Compose,
`NODE_ENV=production` (the default in `.env.example`) makes a service refuse to
boot without the ones it needs.

## 2. Run it — Docker Compose

Every service builds from source via `build:` in `docker-compose.yml` —
there's no dependency on a prebuilt/pushed image, so a plain `docker compose
up --build` (or the `make` targets below) works for anyone who clones the
repo, with no registry access required.

**Local development** (hot reload, source mounted into the containers):

```bash
make dev
```

This runs `docker-compose.yml` + `docker-compose.dev.yml`, which overrides
the app services to build only through the Dockerfile's `build` stage and
run `tsx watch` against your local `packages/*` instead of the compiled
`dist/`. Edit source, the running service picks it up. `kick` and `dashboard`
have no such override: they run their normal build, so rebuild them after a
change.

**Production-shaped stack** (compiled `dist/`, no source mounts):

```bash
make up
```

Both bring up `postgres`, `redis`, and all eleven app services
(`core`, `twitch`, `youtube`, `tiktok`, `kick`, `integrations`, `tts`, `ai`,
`overlays`, `public-api`, `dashboard`), plus `alloy`, a telemetry collector that
idles unless you set `OTEL_ENABLED=true` (see [observability.md](observability.md)).
`core` applies any pending schema
migrations itself on startup (see [§10](#10-database-migrations)) — a fresh
Postgres volume just works, no separate step needed.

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
the initial local admin login (username/password). Optional SSO — Twitch,
YouTube (both reuse whatever OAuth app you configure in
[§4](#4-connect-twitch)/[§5](#5-connect-youtube)), and generic OIDC SSO
(`REALM_URL`/`CLIENT_ID`/`CLIENT_SECRET` in
`.env`, redirect URI `<your dashboard origin>/api/auth/oidc/callback`) — layers
on top of local auth, it doesn't replace it.

For an install with OIDC only, set `LOCAL_LOGIN_ENABLED=false` on the
`dashboard` service: there is no password form then, and the first OIDC login
becomes the owner. Compose does not pass this variable on from `.env`, so add it
to the `environment:` of `dashboard` in `docker-compose.yml`.

## 4. Connect Twitch

Twitch requires **your own** Twitch Developer application — streamtool never
ships a shared OAuth client, so every install draws against its own rate
limits.

1. Go to [dev.twitch.tv/console](https://dev.twitch.tv/console) → **Register
   Your Application**.
2. **OAuth Redirect URLs**: in the dashboard, open **Platforms**
   (`/platforms`) — it shows both exact redirect URIs to paste, based on
   `DASHBOARD_PUBLIC_URL`. Add **both**, not just the first:
   - `<your dashboard origin>/api/platforms/twitch/connect/callback` — connecting
     the streamer/bot account (chat, EventSub, mod actions).
   - `<your dashboard origin>/api/auth/twitch/callback` — the Login page's
     "Twitch" sign-in button. Twitch rejects a redirect_uri that wasn't
     explicitly registered, even on the same app — skipping this one is why
     "Log in with Twitch" fails while the Platforms page's own Authorize
     button (which uses the first URI) works fine.
3. **Category**: "Chat Bot" or "Application Integration" both work.
4. Save, then copy the **Client ID** and generate a **Client Secret**.
5. Back in the dashboard's Platforms page, paste both into the Twitch form
   and **Save Twitch app**.
6. Click **Authorize** under "Streamer" and log in as your main channel.
7. Optionally click **Authorize** under "Bot account" and log in as a
   separate bot account, so chat messages/mod actions don't come from your
   main login. One app authorizes both roles.

**After an upgrade that adds permissions**, the Platforms page shows "Reconnect
Twitch to turn on: ...". Chat and alerts keep working until you do; only the
listed features stay off. Reconnect the streamer account, and the bot account
too if you use one (chat settings, announcements and shield mode run as the bot,
which must be a moderator of your channel).

The connector requests these scopes automatically (no need to configure
them in the Twitch console): `chat:read`, `chat:edit`,
`channel:manage:broadcast`, `channel:manage:predictions`,
`channel:manage:polls`, `channel:manage:redemptions`,
`channel:read:redemptions`, `clips:edit`, `moderator:manage:banned_users`,
`moderator:manage:chat_messages`, `moderator:manage:shoutouts`,
`moderator:read:followers`, `user:read:email`, `channel:read:ads`, `channel:manage:raids`,
`channel:manage:vips`, `moderator:manage:shield_mode`,
`moderator:manage:chat_settings`, `moderator:manage:announcements`,
`user:read:follows`, `bits:read`, `channel:read:subscriptions`,
`channel:read:goals`, `channel:read:hype_train`, `moderator:read:chatters`,
`channel:moderate`, `moderation:read`. That's what enables EventSub,
chat, moderation actions, predictions/polls, and channel point redemptions.

## 5. Connect YouTube

YouTube's Data API v3 has a shared daily quota **per OAuth client** — this
is why tools that ship one shared client have unreliable YouTube support.
Each install (and optionally each bot account) uses its own Google Cloud
project.

**This is a real ceiling even for a single, correctly-configured install —
not just a "don't share a client" problem.** Polling Live Chat every 5s
costs ~5 quota units per call, which works out to roughly 86,000 units/day
for one channel streaming continuously — well past the **10,000 units/day**
default allocation a fresh Google Cloud project starts with. `packages/
youtube/src/quota.ts`'s `AdaptivePoller` backs the poll interval off
automatically under quota/rate warnings (and respects whatever
`pollingIntervalMillis` YouTube's own API response recommends, which
already lengthens on its own when chat is quiet), so a quota bump doesn't
mean the bot goes fully offline — but you'll see YouTube events lag behind
Twitch/TikTok's until either the quota resets (midnight Pacific time) or
you request an increase:

1. [Google Cloud Console](https://console.cloud.google.com/) → **APIs &
   Services → Quotas & System Limits**, filter to "YouTube Data API v3".
2. Select the "Queries per day" quota → **Edit Quotas** → request a higher
   limit, with a one-line justification ("self-hosted chatbot polling Live
   Chat for a single channel"). Google's response time varies (often same
   day for a modest increase, sometimes longer) — request this *before* you
   need it, not mid-stream.
3. If you'd rather not wait on an increase, the free tier headroom stretches
   further if you accept a longer minimum poll interval: set
   `YOUTUBE_POLL_INTERVAL_MS` (default 5000) on the `youtube` service to
   raise the floor `AdaptivePoller` starts from, and/or
   `YOUTUBE_POLL_INTERVAL_MAX_MS` (default 60000) to raise how far it's
   allowed to back off under sustained quota pressure.

1. In [Google Cloud Console](https://console.cloud.google.com/), create a
   project (or reuse one).
2. **APIs & Services → Library**: enable **YouTube Data API v3**.
3. **APIs & Services → Credentials → Create Credentials → OAuth client ID**,
   application type **Web application**.
4. **Authorized redirect URIs**: the dashboard's Platforms page shows both
   exact values — add **both** to the same OAuth client:
   - `<your dashboard origin>/api/platforms/youtube/connect/callback` —
     connecting the streamer/bot account.
   - `<your dashboard origin>/api/auth/youtube/callback` — the Login page's
     "YouTube" sign-in button. Same reasoning as Twitch's second URI above:
     Google rejects an unregistered redirect_uri.
5. If the OAuth consent screen is in "Testing" mode, add the Google account
   you'll authorize as a test user (or publish the app).
6. Copy the **Client ID** and **Client secret**.
7. In the dashboard's Platforms page, paste them into the **Streamer OAuth
   client** form and save, then click **Authorize** under "Streamer".
8. Optional bot account: unlike Twitch, YouTube's streamer and bot rows are
   fully independent — the bot can use the *same* Google Cloud project or a
   completely separate one (recommended, since it gets its own quota). Fill
   in the **Bot OAuth client** form and authorize separately.

Scopes requested: `https://www.googleapis.com/auth/youtube`,
`https://www.googleapis.com/auth/youtube.force-ssl`, `openid`, `email` —
covers Live Chat read/moderate, membership/superchat events, and identity.

## 6. Connect TikTok

TikTok LIVE has no public API, so there's no OAuth step — the `tiktok`
connector uses [`tiktok-live-connector`](https://www.npmjs.com/package/tiktok-live-connector)
against the public LIVE room for a given username.

1. In the dashboard's Platforms page, under **TikTok**, enter the streamer's
   **TikTok username**.
2. **Session ID** is optional — only needed for age-restricted or private
   rooms. If you need it: log into TikTok in a browser, open dev tools →
   Application/Storage → Cookies, and copy the `sessionid` cookie value. It's stored encrypted, same as every other credential.
3. Save. The connector picks up the room automatically whenever that
   username goes live — no separate "authorize" step.

### Connect Kick

Like YouTube, Kick needs your own app, and the bot account can use the same app
or another one. This connector was written from Kick's documentation and has not
been checked against a live account.

1. In [Kick's developer settings](https://kick.com/settings/developer), create an
   app. Add the redirect URI the Platforms page shows,
   `<your dashboard origin>/api/platforms/kick/connect/callback`.
2. Set the app's webhook address to `<kick service origin>/webhook`. Kick sends
   chat, follows, subs, bans and going live to it, so it has to be reachable from
   the internet: put your reverse proxy in front of the `kick` service (port 4009,
   which Compose binds to `127.0.0.1` only).
3. On the Platforms page, save the client ID and secret under **Streamer OAuth
   app**, then click **Authorize**. The same goes for the optional bot account.

Scopes requested: `user:read`, `channel:read`, `channel:write`, `chat:write`,
`events:subscribe`. Croft can chat and set the title on Kick, but not delete
messages, time out or ban.

## 7. Integrations

Integrations live on the dashboard's **Integrations** page (`/integrations`)
— one card per built-in type, each with a checkbox to enable it and its own
config fields right there. Each toggles independently. DonorDrive has its own
section further down that page, Home Assistant is on the **Room Lights** page
([§29](#29-room-lights-home-assistant)).

Ko-fi, Patreon, PayPal and Throne send webhooks, so `<integrations origin>` below
is an address of the `integrations` service that the internet can reach. Compose
binds it to `127.0.0.1:4004` only: put your reverse proxy in front of it. For
programs on the same computer (OBS, VTube Studio, Voicemod, T.I.T.S.), use
`ws://host.docker.internal:<port>` under Compose; `localhost` is the container
itself.

| Integration | Config fields | Notes |
|---|---|---|
| `discord` | `webhooks[]`, `botToken`, `commandPrefix`, `channels[]` (`purpose`, `channelId`), `mirrorChannelId` or `mirrorWebhook` | Webhook URLs for outbound posts; bot token only needed for a two-way bot and for posting to `channels[]`. The mirror fields are explained below |
| `obs` | `url`, `password` | OBS WebSocket (`obs-websocket`, built into OBS 28+) — Tools → WebSocket Server Settings |
| `vtubestudio` | `url`, `authToken` | VTube Studio's API plugin — enable it in VTS settings, first connection prompts for the token in-app |
| `osc` | `listenPort`, `listenAddress`, `targets[]` | Defaults to loopback-only (127.0.0.1) on purpose — unauthenticated UDP; widen `listenAddress` **and** the compose/helm port binding together if you need LAN access |
| `midi` | `inputPortName` | Reads a local MIDI input device — only meaningful running on real hardware, not in a container without device passthrough |
| `kofi` | `verificationToken` | Ko-fi → Settings → API, webhook URL is `<integrations origin>/integrations/kofi/webhook` |
| `patreon` | `webhookSecret` | Patreon's creator webhook settings, same URL pattern: `/integrations/patreon/webhook` |
| `paypal` | `anonymous`, `sandbox` (both optional) | No secret to paste — see below |
| `streamelements` | `jwt` | Tips/donations only — StreamElements Account → Channels → "Show secrets" for the JWT. Outbound connection, no webhook URL to configure |
| `throne` | `secret` | `/integrations/throne/webhook` |
| `pulsoid` | `accessToken` | Heart-rate overlay data, token from your Pulsoid account |
| `donordrive` | `domain`, `participantId` | Powers **Extra Life**, **St Jude PLAY Live**, and any other DonorDrive-hosted charity platform — no secret needed, campaign donation data is public. Find `domain`/`participantId` on your own org's Fundraising Page URL |
| `crowdcontrol` | `ccUID` | Crowd Control's public PubSub WebSocket — read-only, reports viewer effect purchases as events |
| `tits` | `url` | T.I.T.S.'s local WebSocket — ⚠️ best-effort/unverified, community-documented API, no officially published spec |
| `voicemod` | `url`, `clientKey` | Voicemod's local WebSocket — command-dispatch only, ⚠️ exact action names unverified against a live instance |
| `minecraft` | `host`, `port` (default 25575), `password` | RCON command dispatch — run raw server commands (`whitelist add`, `say`, `kick`, ...) from an Action step, e.g. wire a channel-point redemption to whitelist the redeemer |
| `rcon` | `servers[]` (`name`, `host`, `port`, `password`) | Game servers other than Minecraft with a Source RCON console, for [game effects](#31-game-effects) and the `rcon.command` step |
| `liveprofessor` | `host`, `port` | Audioström LiveProfessor, outbound OSC — global snapshot/view set/cue recall, selected-plugin bypass. No fixed OSC port; add a matching OSC controller entry in LiveProfessor itself (Options → Hardware Controllers) with the same port |
| `x32` | `mixers[]` (`name`, `host`, `port`, defaults to 10023) | Behringer/Midas X32 or M32, outbound OSC — channel/main mute/fader, scene/cue/snippet recall. Supports up to two consoles at once, addressed by `name` per Action step (e.g. a front-of-house desk and a separate stream-mix desk) |

Kick is on the **Platforms** page: see [Connect Kick](#connect-kick).

### Go-live posts to Bluesky and Mastodon

Off until you enable it on the Integrations page. One post goes out when you go live, however
many platforms you stream to, after a short wait (default 60 seconds) so the title is current.
It can be updated or deleted when the stream ends. Status is listed on the **Stream title &
posts** page.

- **Bluesky:** your handle and an [app password](https://bsky.app/settings/app-passwords), never
  your account password. The Bluesky app does not show edits, so "update" replaces the post.
- **Mastodon:** your server's address and an access token with the `write:statuses` scope
  (Preferences → Development → New application).

Template fields: `{title}`, `{game}`, `{link}`, `{platforms}`; `\n` starts a new line. An `@name`
inside a title or game never notifies anyone on Mastodon.

A stream counts as live for as long as the connectors keep seeing it, however long it runs. Kick
reports going live through its webhooks (the address set on your Kick app); reconnect Kick if the
`livestream.status.updated` subscription is missing.

### Discord chat mirror

Off until you name a channel on the Discord integration: **channel ID** (needs the bot token) or
**webhook name** (one from the webhooks list). Lines are sent in batches every few seconds,
nobody is ever pinged, and during a flood or a long outage the old lines are dropped with a note.
Follows are not listed.

A message deleted while it waits is not sent; one already mirrored is edited to *removed by a
moderator*. A timeout or ban also holds back that person's waiting lines. The moderator is named
when the platform says who it was.

| Platform | Mirrored |
|---|---|
| Twitch | chat, subs, gifted subs, bits, raids, bans, timeouts, deleted messages |
| YouTube | chat, memberships, gifted memberships, Super Chats, bans, timeouts, deleted messages |
| TikTok | chat, gifts |
| Kick | chat, subs, gifted subs, bans, timeouts |

Tips from PayPal, Ko-fi, StreamElements, DonorDrive and the like are listed too.

### One title for every platform

**Stream title & posts** (`/stream`) sets the title on every connected platform and shows what
each one answered. The `stream.set_title` action step does the same from a command.

- **Vertical stream (streaming horizontal and vertical to YouTube at once):** the vertical
  broadcast is the one picked on the Settings page, one Croft made as vertical, or one bound to
  the "Stream key for the vertical broadcast" saved on the Stream page, in that order. Set the key
  once and you never pick a broadcast again. Its title is the optional **Title for the vertical
  stream** (Stream page, Overview, `verticalTitle` in the `stream.set_title` step and in
  `POST /stream/title`), used as typed and only that time. Without one it is prefix + main title
  + suffix, saved on the Stream page (default: no prefix, suffix ` [Shorts]`, at most 40
  characters each); the main title is shortened to fit YouTube's 100. Twitch, Kick and go-live
  posts always get the main title.

- **YouTube:** the live broadcast is renamed, or the next scheduled one if nothing is live
  (YouTube keeps 100 characters), together with its vertical broadcast. A start time moves only
  the broadcast you pick; with nothing picked, Croft reuses one it made within an hour of that time
  or schedules a new one; while you are live, the live title stays and a
  new broadcast is scheduled. If there is none, Croft can create a scheduled one, for now or a time you choose. This is off for the
  Overview title box and the action step until you save it on the Stream page. To have your
  encoder feed the new broadcast, press Refresh there and choose the stream key; choose a second
  key for a vertical (Shorts) broadcast. YouTube's API has no vertical setting of its own.
- **Kick:** reconnect Kick once on the Platforms page to grant `channel:write`, and make sure
  your Kick app has that scope.
- **TikTok:** TikTok has no official API to set a LIVE title. Set it in the TikTok app or LIVE
  Studio.

### PayPal

PayPal has no per-account signing secret to configure — instead of a shared
secret, every inbound webhook (an "IPN") gets verified by immediately POSTing
the exact same payload back to PayPal's own servers and checking they echo
back the literal string `VERIFIED`. So setup is just:

1. PayPal (personal or business account) → **Account Settings → Notifications
   → Instant Payment Notifications (IPN) → Update** (some account types find
   this under **Account Settings → Website preferences** instead — PayPal has
   moved this a few times).
2. Set the IPN URL to `<integrations origin>/integrations/paypal/webhook` and
   turn IPN notifications **on**.
3. On the dashboard's Integrations page, enable the PayPal card. Leave
   `sandbox` unchecked for a real/live PayPal account — only check it if
   you're testing against PayPal's sandbox environment specifically.

Only `payment_status=Completed` payments become donation events — pending,
refunded, and reversed payments are acknowledged (so PayPal doesn't retry
the delivery) but otherwise ignored.

**Venmo and CashApp have no equivalent — this is a real platform limitation,
not something missing from this setup.** Neither exposes any public API or
webhook for "notify me when a personal account receives a payment." The only
practical workaround is routing through a third-party automation tool (e.g.
Zapier/IFTTT reading a payment-notification email and forwarding it) into
this project's **generic HTTP poll** or **generic WebSocket client**
connectors below — there's no dedicated integration for either service to
configure.

Plus two generic connectors for anything not in the list above, each with
its own form on the Integrations page:

- **Generic WebSocket client** — name + `wss://` URL, for any service that
  pushes JSON events over a websocket.
- **Generic HTTP poll** — name, URL, and a JSONPath expression to extract
  the events to watch for from a polled endpoint.

## 8. AI personas (optional)

The `ai` service is entirely optional — it starts fine with no provider
configured (persona CRUD still works), it just skips chat/commentary/
moderation-assist and translation until you point it at a model:

```bash
AI_PROVIDER=ollama        # or "openai" for anything OpenAI-compatible
AI_BASE_URL=http://your-ollama-host:11434
```

`AI_PROVIDER=openai` covers Ollama's own `/v1` route, LM Studio, vLLM,
llama.cpp server, text-generation-webui, OpenRouter, or OpenAI itself — set
`AI_API_KEY` if the endpoint requires auth. This repo doesn't provision its
own model server; point it at whatever you already run.

## 9. Run it — Kubernetes / Helm

Two charts, in `helm/`:

- **`helm/streamtool`** — the main stack (core, connectors, TTS, AI,
  overlays, dashboard, in-chart Postgres/Redis).
- **`helm/streamtool-public-api`** — the one internet-facing service,
  deployable standalone on a separate host/cluster from the rest.

### Push images to your own registry

The chart's default `image.registry` is the maintainer's private registry. **You must override this** with a registry
you control:

```bash
# From the repo root, build + push each service (repeat per package,
# or script it — image names default to streamtool-<service>)
docker build -f packages/core/Dockerfile -t <your-registry>/streamtool-core:latest .
docker push <your-registry>/streamtool-core:latest
# ...repeat for twitch, youtube, tiktok, kick, integrations, tts, ai, overlays,
# public-api, dashboard
```

The CI pipeline (`.github/workflows/ci.yml`) does this for the maintainer's own
deployment. It builds only the images whose code changed, so not every image has
every version tag.

### Deploy

```bash
helm install streamtool ./helm/streamtool \
  --namespace streamtool --create-namespace \
  --set image.registry=<your-registry> \
  --set image.tag=latest \
  --set auth.secretsKey=<openssl rand -base64 32> \
  --set auth.serviceToken=<openssl rand -base64 32> \
  --set auth.coreWsToken=<openssl rand -base64 32> \
  --set auth.dashboardSessionSecret=<openssl rand -base64 32> \
  --set auth.overlaysToken=<openssl rand -hex 32> \
  --set auth.postgresPassword=<openssl rand -hex 24> \
  --set ingress.host=streamtool.yourdomain.com
```

For anything beyond a quick test, put those secrets in a values file (or
wire up `externalSecrets.enabled` against your own secret store — the chart
supports OpenBao/External Secrets Operator out of the box) rather than
passing them on the command line. Full option list: `helm/streamtool/README.md`.

Two things worth knowing before you deploy:

- **Only `dashboard` can run more than one replica.** Every other service in
  this chart takes its commands from Redis pub/sub, where each copy would carry
  out every command again. The chart refuses to render with more than one, and
  `hpa.core.maxReplicas` is capped at 1.
- **Postgres/Redis ship as in-chart StatefulSets by default** — fine for a
  single install, but a single point of failure with no automated
  failover/backup. For anything beyond that, set `postgres.internal.enabled`
  / `redis.internal.enabled` to `false` and point
  `postgres.externalDatabaseUrl` / `redis.externalUrl` at something you
  manage (e.g. CloudNativePG).

`helm install ./helm/streamtool-public-api` separately if you're running the
viewer-facing API on its own host — see that chart's README for its values
(`core.url`/`core.serviceToken` point it back at the main stack's `core`
service).

## 10. Database migrations

```bash
make db-generate   # generate a migration from schema changes (packages/db)
make db-push       # push schema directly — dev convenience, skips migration files;
                   # needs the images `make dev` builds, the normal ones have no npx
make db-migrate    # run committed migrations manually, if you ever need to
```

`core` runs `runMigrations()` (`packages/db/src/run-migrations.ts`) itself at
the top of its own startup, before it touches anything else in the schema —
both for Compose and a fresh Helm install, so a brand-new Postgres volume
just works with no manual step. This is safe even with multiple `core`
replicas (or a `make db-migrate` run happening to land at the same moment):
every caller serializes on a Postgres advisory lock first, so exactly one of
them actually runs the migration and the rest just wait, then no-op (Drizzle's
own `migrate()` is idempotent — it tracks what's already applied). The
connectors, `integrations`, `tts`, `ai` and `overlays` wait at startup until the
newest migration is in, for at most 4 minutes (`DB_SCHEMA_WAIT_TIMEOUT_MS`), and
then exit and restart. If they log that they are waiting for the database
migrations, look at the log of `core`.

You generally won't need `make db-migrate` by hand — it's there for one-off
cases (checking a migration applies cleanly without
starting the whole stack, CI). Migration metadata is committed under
`packages/db/drizzle/meta/` so this works from a clean checkout without
running `db:generate` first.

`make db-migrate`/`make db-push` run inside a throwaway `core` container on
the Compose network rather than on your host — Postgres has no port
published to the host at all (see `docker-compose.yml`), so a bare
`npm run db:migrate` on your host will always fail with
`DATABASE_URL is not set` (or, if you set it manually, `postgres` won't
resolve as a hostname outside the Compose network either way).

**Heads up on migration `0037` specifically**: it converts every
`timestamp` column to `timestamptz` across 41 tables, since a bare `timestamp` column's stored value is ambiguous across
DST/server-`TimeZone`-GUC changes (`defaultNow()` emits `now()` — a
`timestamptz` — which Postgres silently casts to the session TZ and strips
before storing). Each `ALTER COLUMN ... TYPE` rewrites that table and holds
an `ACCESS EXCLUSIVE` lock for the duration — for most columns that's
instant, but on an install with a long chat history, `chat_messages` and
`events` can be large enough (130k+ rows on one live install) that
this one migration takes noticeably longer than the others and briefly
blocks reads/writes to those two tables while it runs. Plan for a short
pause on `core`'s restart if you're upgrading an established install, same
as any other schema migration — there's no manual step required, this
applies automatically via the same `runMigrations()` path as every other
migration.

## 11. Backup & restore

There is no HA in this deployment — Postgres and Redis are both single
instances with no failover. For a
self-hosted install that's a normal, acceptable trade: the streamer's
machine is a single point of failure regardless, and a bot being briefly
down isn't a business outage. But it means **backup/restore is the entire
availability story**, not a nice-to-have — there is no automatic recovery
path if the Postgres volume is lost.

### What's actually at risk

The Postgres volume (`postgres-data` in `docker-compose.yml`) holds:

- The loyalty economy (`loyalty_points`, `loyalty_ledger`, `redemption_log`)
- Viewer/chat history (`chat_messages`, `events`, `stream_sessions`)
- Every configured action/trigger/automod rule/command
- **Encrypted** OAuth tokens and integration secrets (`platform_accounts`,
  `integrations` — AES-256-GCM, see `packages/shared/src/crypto.ts`)

Uploaded files are not in the database. Back these up too if you use them:

- the `clips-data` volume (clips, and the pictures, sounds and videos uploaded on
  the Overlays page) and the `sfx-data` volume (sound effects)
- the folders `packages/overlays/user`, `plugins` and `user-integrations`

A disk failure, a bad `docker compose down -v`, or a botched volume migration
loses all of it permanently unless you have a backup.

### The `SECRETS_KEY` trap

**A database backup without `SECRETS_KEY` is useless.** Every OAuth token
and integration secret in the database is encrypted with the `SECRETS_KEY`
from your `.env` — restoring the database to a new machine (or after
regenerating `.env`) without the original `SECRETS_KEY` leaves every
platform connection and integration permanently undecryptable. You'd have
to reconnect Twitch/YouTube/TikTok and re-enter every integration secret
from scratch, even though the (unreadable) rows are still there.

**Back up `SECRETS_KEY` alongside every database backup, in a separate
location from the database dump itself** (a password manager entry, a
sealed note — anywhere that survives independently of the Postgres volume).
Losing `SECRETS_KEY` while keeping the database is exactly as bad as losing
the database.

### Backing up

```bash
# Postgres — logical dump via pg_dump, run inside the postgres container
# (no port is published to the host, see section 10 above)
docker compose exec -T postgres pg_dump \
  -U "${POSTGRES_USER:-streamtool}" "${POSTGRES_DB:-streamtool}" \
  | gzip > "streamtool-$(date +%Y%m%d-%H%M%S).sql.gz"

# SECRETS_KEY — copy it out of .env into your backup location. Do NOT commit
# it to git or store it in the same place as the database dump.
grep '^SECRETS_KEY=' .env
```

A `pg_dump` is a live, consistent snapshot — it does not require stopping
the stack. Schedule it however you'd schedule any cron job on the host (a
plain `crontab` entry calling the command above is enough for most
installs); this repo does not ship a built-in scheduled-backup mechanism.

Keep more than one backup generation — a single most-recent backup doesn't
protect against a bug that corrupts data silently for a while before it's
noticed.

### Restoring

```bash
# 1. Bring up a fresh stack (or point at a fresh Postgres volume) with the
#    SAME SECRETS_KEY as when the backup was taken — see the trap above.
#    Copy your saved SECRETS_KEY into the new .env before starting anything.

# 2. Start only postgres so it's reachable, before the rest of the stack
#    tries to migrate against it:
docker compose up -d postgres
docker compose exec -T postgres pg_isready -U "${POSTGRES_USER:-streamtool}"

# 3. Restore the dump:
gunzip -c streamtool-20260101-120000.sql.gz \
  | docker compose exec -T postgres psql -U "${POSTGRES_USER:-streamtool}" "${POSTGRES_DB:-streamtool}"

# 4. Start everything else — core's own runMigrations() (section 10 above)
#    will no-op against an already-migrated schema and the stack comes up
#    against the restored data:
docker compose up -d
```

Verify the restore worked by checking the dashboard's Loyalty page shows
your prior balances, and that a platform really connects (e.g. the bot answers
in Twitch chat, no errors in `docker compose logs twitch`). The Platforms page
is not proof: it shows an account as connected even when `SECRETS_KEY` didn't
match and the encrypted tokens are unreadable (see the trap above).

**Test your restore procedure before you need it.** A backup you've never
restored from is a hope, not a plan — run through steps 1-4 against a
throwaway `docker compose -p streamtool-restore-test` project at least once
so you know the procedure actually works on your setup.

## 12. Built-in chat commands

A fresh install auto-seeds a set of ready-to-use chat commands on first boot
— no dashboard setup required, most just work as soon as a platform is
connected; the ones marked **off** wait until you enable them. Each is a normal action under the hood (Actions page → find it by
name to customize wording, cooldown, or platform targeting), seeded once via
a guarded database migration so deleting one on your instance doesn't bring
it back on the next deploy. Anyone who deleted one, or whose instance
predates a given command being added here, can re-add it with one click from
the Commands page's **Starter commands** section. That section does not have
`!automod`, `!airport` and the game queue commands; for those, make an action
with the step `automod.manage`, `departure.show`, `queue.join`, `queue.position`
or `queue.manage`.

| Command | Who | What it does |
|---|---|---|
| `!commands` | everyone | Lists every enabled command |
| `!quote`, `!quote <n>`, `!quote add <text>`, `!quote del <n>` | everyone, add and del included (a permission set on the Actions page counts for the whole command) | Quote system — random quote, quote by number, add/remove |
| `!8ball <question>` | everyone | Magic 8-ball |
| `!balance` | everyone | Your points balance |
| `!give <user> <amount>` | everyone | Gift points to another viewer |
| `!top` | everyone | Points leaderboard |
| `!roulette <amount>` | everyone | 50/50 wager, no house edge |
| `!duel <user> <amount>`, `!accept`, `!decline` | everyone | Wager against another viewer, who has 60 seconds to answer |
| `!votekick <user>` | everyone | Chat votes to time somebody out: 5 votes within 60 seconds by default, set on the Settings page |
| `!raid` | everyone | Chat-initiated hype message (not the platform raid event) |
| `!uptime` | everyone | How long the stream has been live |
| `!followage [@user]` | everyone | How long you (or `@user`) have followed — **Twitch only**, no equivalent public API exists on YouTube or TikTok |
| `!accountage [@user]` | everyone | How old your (or `@user`'s) account is — Twitch and YouTube; the `@user` target only works on Twitch (see below) |
| `!redeem [item name]` | everyone | No argument lists redeemable Rewards Store items; `!redeem <item>` redeems it |
| `!songrequest <YouTube URL>` | everyone | Queues a song — plays through the TTS queue (so it never overlaps a TTS line or SFX) and shows in the media-request overlay |
| `!skipsong` | **mod-only**, not auto-seeded | Skips whatever's currently playing (song, TTS line, or SFX) — add it yourself on the Actions page with the step `song.skip` and a moderator-or-higher trigger; it is not among the starter commands |
| `!alerts on` / `!alerts off` | **mod-only** | Mutes/unmutes the alert-box overlay's popups & FX on the fly, without disconnecting the overlay |
| `!permit <user>` | **mod-only** | Grants that viewer a one-time exemption from the link filter below |
| `!automod add\|remove\|list\|enable\|disable` | **mod-only** | Manages auto-moderation rules from chat — see §14 |
| `!command add\|edit\|remove\|cooldown\|permission\|enable\|disable` | **mod-only** | Manages simple text-reply commands from chat |
| `!rafflenew`, `!raffleend`, `!rafflecancel` / `!enter` | **mod-only** / everyone | Opens, draws or cancels a raffle / enters it |
| `!pollnew`, `!pollend`, `!pollcancel` / `!vote <number>` | **mod-only** / everyone | Opens, closes or cancels a chat poll / votes in it |
| `!bingo <n>`, `!bingonew` | **mod-only** | Marks a square of the bingo board, draws a new board (Bingo page) |
| `!airport <name>` / `!airport off` | **mod-only** | Departures board for somebody who announces that they leave — see §24 |
| `!join` / `!position` / `!queue` | everyone (`!queue` sub-commands `next`/`remove`/`clear`/`max` are mod-only) | Viewer game queue — see §16 |
| `!translate [to:es] [text]` | everyone, **off** until enabled | Translates the text, or the last chat message — see §28 |
| `!light <colour>` | everyone, **off** until enabled | Sets the room lights for a moment. Silent until Room Lights is set up — see §29 |
| `!song` | everyone, **off** until enabled | Says what is playing. Silent until Now Playing is set up — see §30 |

Other features bring their own commands, listed in their sections: `!moment`
(§21), the screen games (§22), the points games (§23), `!pick`, `!panic` and
`!checkvip` (§24), `!kappagen` (§25), `!subathon` and `!countdown` (§26),
`!highlight`, `!ask` and `!pixel` (§27), `!effect` and `!pausefx` (§31), and
`!checkin`, `!lurk` and `!rank`
([Viewers](#viewers-check-in-lurk-ranks-and-walk-ons)).

**Link filter** (not a `!command` — it fires on every chat message, seeded as
its own action named "Link filter (!permit enforcement)"): any message
containing a bare URL from a non-moderator gets deleted (where the platform
supports it — see below) and the poster gets a chat warning, unless they were
just `!permit`ted, which is consumed the moment they post one link. This is
deliberately narrow — just URL detection — not the full auto-moderation rule
engine (forbidden words, spam detection, etc., see §14); disable or edit this
action from the Actions page if you don't want it.

A few things worth knowing:

- **`!followage`/`!accountage`'s `@user` targeting is Twitch-only.**
  YouTube's `!accountage` only checks your own account — resolving someone
  else's channel ID from a typed username needs a much costlier YouTube
  `search.list` call, so it's intentionally not wired up.
- **`!followage` needs a Twitch reconnect on any account connected before
  this feature shipped.** It requires the `moderator:read:followers` scope;
  an account authorized before that scope existed won't have it until you
  reconnect via the Platforms page. Until then, `!followage` replies with a
  friendly "couldn't check right now" instead of silently doing nothing.
- **The link filter can only delete a message on platforms that expose a
  message ID and a delete API** — currently Twitch and YouTube. On Kick the
  chat warning is posted, but the message stays. On TikTok neither works: Croft
  can't remove messages or post in chat there.
- **Mod-only commands need the poster to actually be recognized as a
  moderator by the connector**, not just a Twitch/YouTube badge existing in
  the abstract — this is read from the same chat event that carries the
  message, no extra API call.

## 13. Clips & end-credits overlays

Two content overlays, both browser-source (no chat command triggers them —
add them as OBS/whatever Browser Sources like any other overlay from the
Dashboard's Overlays page).

**Clips (`/overlays/clips`)** — BRB filler that plays a random clip, then
advances to another when it ends. Draws from two merged sources: your own
Twitch clips (fetched live via Helix — nothing's stored locally for these)
plus anything you upload yourself on the Dashboard's **Clips** page.
Uploads support `.mp4`/`.webm`/`.mov`, up to 200MB each.

Built to work for both a landscape and a vertical/Shorts-style scene without
needing two separate overlay builds — the player always letterboxes/
pillarboxes (never crops or stretches) regardless of the source video's
aspect ratio. If you run separate scenes for each, tag each upload's
orientation (horizontal/vertical) on the Clips page and point each scene's
Browser Source at the matching filtered URL instead of the plain one:

- `/overlays/clips?orientation=horizontal` — landscape uploads + all Twitch
  clips (Twitch clips are always landscape, so they're included here but
  never in a vertical-filtered request)
- `/overlays/clips?orientation=vertical` — vertical-tagged uploads only
- `/overlays/clips` (no param) — everything, regardless of orientation

**End credits (`/overlays/credits`)** — a scrolling roll (SogeBot's own
credits overlay was the reference this was modeled on) with three sections:
an all-time points leaderboard, this stream's top chatters, and this
stream's recent subs/gifts/cheers/Super Chats/donations/follows/raids. Section sizes and
scroll speed are configurable from the Overlays page's **End credits roll**
section (also overridable per-Browser-Source with `?speed=<px/sec>`). The
per-session sections need chat/event logging enabled (Settings page) to have
anything to show — the all-time points leaderboard works regardless, since
it reads the loyalty-points table directly rather than the opt-in chat/event
log.

Neither overlay needs any extra environment variables beyond what's already
required for Twitch (clips) — `TWITCH_URL` defaults correctly for Docker
Compose (`http://twitch:4001`) and only needs overriding for a non-default
Kubernetes/Helm service name.

## 14. Auto-moderation

Two separate, independently-configurable moderation layers, both off unless
you turn them on:

**Rule engine** (Dashboard → Auto-Moderation page, or `!automod` in chat) —
checked against every chat message from anyone below a rule's own exemption
level (moderators and the broadcaster are always exempt, regardless of what
you set). Seven rule types, modeled on SogeBot's and StreamElements'
established defaults:

| Rule type | Trips when... | Default threshold |
|---|---|---|
| `word` | message contains the configured word/phrase (case-insensitive substring) | — |
| `symbol_spam` | non-alphanumeric character fraction ≥ threshold | 50%, min. message length 15 |
| `caps_spam` | uppercase-letter fraction ≥ threshold | 50%, min. message length 15 |
| `longmessage` | message longer than the configured character count | 300 chars |
| `repeated_chars` | any single character repeats N+ times in a row | 10 in a row, min. message length 15 |
| `color_spam` | a raw mIRC color-control byte, or the same symbol 5+ times in a row, appears in the message | — |
| `emote_spam` | more than N Twitch emotes in one message (Twitch-only; other platforms/no emote data fall back to a rough count of capitalized words) | 15 |

A rule's `minLength` (where applicable) means the rule is skipped entirely
for messages shorter than that — a 3-character "!!!" shouldn't trip
`symbol_spam` just because it's 100% punctuation.

Each rule has its own action — **warn** (chat reply only), **delete**
(message removed, where the platform supports it — Twitch and YouTube, not
TikTok or Kick, same limitation as the link filter), or **timeout** (delete +
a configurable-duration timeout, same platforms). `delete`/`timeout` rules
don't act immediately on a first offense — a configurable number of
**warnings** (default 3, Settings page, 1-hour decay per user) comes first;
only once a viewer reaches that number does the real delete/timeout actually
fire (and their warning count resets). With the default, that is the third
offense. A `warn`-action rule always just
warns, with no threshold logic — warning is its only behavior.

Manage rules from the dashboard or from chat:

```
!automod add <name> <word|symbol_spam|color_spam|caps_spam|longmessage|repeated_chars|emote_spam> <value> [warn|delete|timeout]
!automod remove <name>
!automod list
!automod enable <name>
!automod disable <name>
```

`<value>` is a single word/number for most rule types, except
`caps_spam`/`repeated_chars`, which take a comma-separated
`<minLength>,<threshold>` pair (e.g. `!automod add no-caps caps_spam 15,0.5 timeout`
or `!automod add no-spam repeated_chars 15,10`). The thresholds of `symbol_spam`,
`caps_spam` and `color_spam` are fractions from 0 to 1: write 50% as `0.5`. With
`50`, a `caps_spam` rule is saved but never trips.

This is separate from — and runs alongside — the bare-URL **link filter**
(`!permit`, §12), which is deliberately narrow (URL detection only) and
was never meant to be the general rule engine.

**AI-assisted moderation** (AI Personas page) — a per-persona toggle,
**off by default**. When enabled, that persona's own system prompt is used
as a moderation policy: every chat message is run through it, and if the
model flags a message, a `moderation.flag` StreamEvent fires with the
model's suggested action (none/delete/timeout/ban) and reasoning. This
service never acts on its own suggestion — build an Action triggered on
`moderation.flag` with whatever `mod.*` steps you want (delete/timeout/ban,
or nothing at all if you just want to review flags manually) to decide what
actually happens. Only enable this for a persona whose system prompt is
genuinely written as a moderation policy — a generic chat-bot persona
given this toggle will produce nonsense verdicts.

## 15. Timers

The **Timers** dashboard page is a dedicated overview of every
timer-triggered Action across the whole install — not a new mechanism.
Timer triggers (`triggerType: 'timer'`, with an interval) already existed
as a field buried inside each Action's own edit form; this page just lists
every one of them in one place (schedule, last run time, enabled toggle) so
you don't have to open each Action individually to see what's scheduled.
That form also has a cron expression field: it is saved but not used, so
always set an interval. Create/edit a timer trigger the same
way as always, from an Action's own edit page — this page is a read+toggle
surface on top of that, not a separate place to author one.

The one thing you can author here is a **rotating message**: a list of lines,
posted one after the next. It is meant for promos, so it can wait:

- **only while live** — the interval is counted from going live. "Live" is
  known from Twitch, YouTube, TikTok and Kick. A platform that
  has not been seen live for 30 minutes (its service was down, say) no longer
  counts.
- **after N chat lines** — nothing posts until chat has said that much since
  the last post.

Any timer can be given these two rules in the "waits for" column; existing
timers have neither and behave as before. The bot's own messages do not count as
chat lines (without a bot account, that is the streamer account). A timer that had to wait does not
catch up with a burst: waiting timers post one at a time, at least a minute
apart. Rotating messages post to Twitch, YouTube and Kick (TikTok cannot be
posted to).

## 16. Game queue

A **viewer** queue — "who's up next to play with the streamer" / a co-op
sign-up list — separate from the song-request queue. Persistent by
default: a viewer's position survives a restart or reconnect, and does
**not** auto-clear when a new stream starts (clear it yourself from the
Dashboard's Queue page or `!queue clear` when you want a fresh start).

```
!join                 join the queue (everyone)
!position              check your own spot (everyone)
!queue                 same as !position — shows your own status
!queue list            list everyone currently queued, in order (everyone)
!queue next            mod-only — pops the next person, announces who's up
!queue remove <user>   mod-only — removes a specific viewer
!queue clear           mod-only — wipes the whole queue
!queue max <n>         mod-only — sets the queue size cap (20 by default)
```

The Dashboard's **Queue** page mirrors all of the mod actions above (pop
next, remove, clear, set max size) plus a live list, and there's a
matching `/overlays/queue` Browser Source showing the current queue
on-screen with the next person up highlighted.

## 17. Chat overlay: platform badges, third-party emotes, horizontal layout

The `chat-box` overlay (`/overlays/chat-box`) shows a small platform badge
per message (twitch/youtube/tiktok/kick) and renders 7TV, BTTV,
and FFZ emotes inline — all three services, not just one. Emote lookups
run entirely client-side in the browser (all three APIs allow
cross-origin requests, confirmed directly, no API key needed) — if a
service is slow or unreachable, its emotes just don't render for that
session; the rest of chat still works normally.

Emote lookups need to know which Twitch channel's emote sets to pull —
pass both on the Browser Source URL, since the three services key off
different identifiers: `?channel=<twitchLogin>` (FFZ, keyed by login) and
`?twitchUserId=<numeric id>` (7TV + BTTV, keyed by numeric Twitch user
ID). Missing either param just means that service's channel-specific
emotes are skipped — BTTV's global set and message text still render
fine either way.

Two more parameters work on both chat boxes: `?platforms=twitch,kick` shows only
those platforms, and `?fade=<seconds>` sets how long a message stays (`0` keeps
it until newer ones push it out).

**Horizontal layout is a separate overlay**, `/overlays/chat-box-horizontal`
 — not a toggle on `chat-box`. If you want a horizontal ticker-style chat
strip instead of (or alongside) the standard vertical chat-box, add it as
its own Browser Source; both overlays get the same platform badges and
emote rendering.

## 18. Watch-time loyalty accrual

Currently-active viewers earn loyalty points once a minute just for
watching. The per-minute rate is configurable **per platform** (Settings
page; Kick has no field there and always gets the default) — defaults to
1 point/minute for any platform you haven't explicitly set. Where the viewers come from depends on the platform:

- **Twitch:** the list of who is in chat (Get Chatters), read every minute while live. It needs the
  `moderator:read:chatters` scope, so reconnect Twitch after upgrading; a separate bot account has
  to be a moderator. Without it no Twitch viewer earns anything.
- **TikTok:** join events.
- **YouTube and Kick:** neither has a viewer list, so a viewer counts for 10 minutes after each chat
  message, while something is live.

Known chat bots and your own connected accounts are left out.

## 19. Random steps, queues and run history

On an Action's edit page, **Add a step** builds the new step types (you can
also edit the JSON):

- **random** picks one branch by weight (3 is picked three times as often as 1).
- **action.run** runs another action. A loop (A calls B calls A) is refused, a
  chain stops at 5 actions deep, and one run stops after 500 steps.

**Queue**: actions with the same queue name run one at a time, which keeps
alerts from talking over each other. The queue moves on when the last step is
done, so end an alert with a `delay` step as long as the alert shows. A queue
holds at most 100 waiting runs; more are recorded as skipped. Waiting runs
survive a restart, but ones older than 10 minutes are dropped.

**Run History** (owner and editor only) shows what ran and whether it worked,
including what OBS, Twitch or Discord answered. Runs are kept for 7 days; change
that on the page (up to 365; 0 keeps no history).

- Viewer names, messages and step values are kept only when the Settings page
  would log that event anyway: **chat logging** for chat, **event logging** for
  subs, donations, raids and the like. Otherwise a run keeps the action, time,
  result, step types and platform.
- E-mail addresses, and values that look like passwords, tokens, keys or webhook
  URLs, are removed before they are stored, and custom code is not stored. Do not
  rely on that for secrets typed into ordinary text.
- A run waiting in a queue holds the full event until it has run.
- **Run again** uses the stored copy, so it is refused when something was left out
  of it, and for runs that move loyalty points.

**When the database is away for a moment**, actions wait and are tried again about 30 to 45
seconds later. One that is too old by then does not run, and Run History shows it as skipped, with the
reason:

- chat commands, replies and scene changes from chat: 60 seconds (`CORE_ACTION_MAX_AGE_MS`)
- subs, gift subs, bits, tips, superchats, gifts, channel point redemptions and raids: 10 minutes
  (`CORE_SUPPORT_MAX_AGE_MS`)

Both are set in milliseconds on the `core` service; set the second one on `overlays` too, for the shoutout
to a raider. An action that broke off half way is never run again.

## 20. OBS actions

Besides scene switching, source show/hide and start/stop of stream and
recording, actions can switch a source filter on or off, mute, set volume,
change a text source, restart media, save the replay buffer and add a recording
chapter. All need the OBS integration (section 7).

- **Replay buffer** must be running in OBS before it can be saved.
- **Recording chapters** need OBS 30.2 or newer, a running recording and the
  Hybrid MP4 format.
- **obs.raw** sends any other obs-websocket request. Because it can do anything
  OBS can, only the **owner** role can add it in the dashboard.

## 21. Mark the moment

`!moment [note]` sets a Twitch stream marker and an OBS recording chapter,
saves the replay buffer, makes a Twitch clip and posts the clip to Discord. It
is **off** until you enable the `!moment` action on the Actions page, and only
moderators and you can use it (30 second cooldown).

- **Stream Deck**: through the Streamer.bot-compatible WebSocket, run
  `DoAction` with the action's id.
- **Discord**: map a channel purpose named `clips` (needs the bot token), or set
  `discordWebhook` on the step to the name of a configured webhook.
- Markers and clips are Twitch only, and Twitch accepts them only while you are
  live. A part that cannot run is named in Run History; the others still run.

## 22. Screen games: catching, drop/plinko, stream avatars

All three are **off** until you switch them on, each on its own dashboard page
(Catching Game, Drop Game, Stream Avatars). Each also has its own browser
source; add the ones you use in OBS with the URL shown on that page.

| Game | Commands | Overlay | Look (Overlays page; URL parameter overrides) |
|---|---|---|---|
| Catching game | `!catch`, `!catch great`, `!catch ultra`, `!pokedex` | `/overlays/catch` | `x`, `scale`, `sound=0` |
| Drop game | `!drop [emote]`, `!plinko [emote]` | `/overlays/drop` | `sound=0`, `best=0`, `scale`; URL only: `channel`, `twitchUserId` |
| Stream avatars | `!jump`, `!dance`, `!hug <name>`, `!hugs on\|off`, `!outfit [name]` | `/overlays/avatars` | `scale`, `names=0`; URL only: `max` |

- **Points.** Balls, drop entries and outfits are paid with loyalty points,
  which are kept per platform. Prices and prizes are set on each page.
- **Landing spots** are decided by the server, so every copy of the overlay
  shows the same result and score.
- **Emotes in the drop game.** Twitch emotes work as typed. Add
  `channel=<login>&twitchUserId=<id>` to the overlay URL for your channel's
  7TV/BTTV/FFZ emotes.
- **Hugs** need both viewers on screen, and `!hugs off` opts a viewer out.
- **Hidden viewers.** Each page has a list that keeps a viewer off all three
  games, the best of the day and the leader lists. Hide someone by the name you
  see; a YouTube viewer can only be hidden once they have chatted while a game
  or the chat log was on. While at least one game is on, bans and timeouts from
  Twitch, YouTube and Kick are added automatically, a timeout for as long as it lasts
  (10 minutes if the platform gives no time). A Twitch unban lifts them;
  YouTube and Kick report no unban, so remove those on the page. Croft gets no
  bans from TikTok. Auto-moderation word rules also apply to names.
- **TikTok** cannot send chat messages, so TikTok viewers only see results on
  screen.
- **Old rows.** Drop throws and Pokemon appearances are deleted after a week;
  the Pokedex is kept.
- **PokeAPI.** The catching game and the Pokeball overlay fetch names and
  sprites from PokeAPI and cache them in the database, so the `core` and
  `overlays` services need outbound HTTPS.

### Pokeball overlay

`/overlays/pokeball` shows a party of six balls. It is not a game: you set it on the dashboard's
**Pokeball** page, and viewers have no command for it.

- Pick one of the six places, then its kind of ball and its Pokemon (search by name or number).
  **Recall** closes the ball again; a place without a Pokemon shows a closed ball.
- There are 38 balls from the games, and the **Stream Ball** drawn by Croft, which every place
  starts with.
- The balls line up to fit the browser source: wide for a row, tall for a stack.

## 23. Points games and the prize wheel

Chat games that use the loyalty points you already have. Points are play money
with no cash value. **Every game is off** until you switch it on under
**Points Games** in the dashboard; switching it on also enables its chat
commands. Who may use each command is changed on the Commands/Actions pages
like any other. The server decides every result and the overlay only shows it.

| Game | Overlay (`/overlays/...`) | Chat commands |
|---|---|---|
| Prize wheel | `wheel` | `!spin [wheel name]` (mods) |
| Boss fight | `boss` | `!boss [name]` (mods), `!attack` |
| Heist | `heist` | `!heist <points>` |
| Slots | `slots` | `!slots <points>` |
| Fishing | `fishing` | `!fish` |
| Five-letter word | `word-game` | `!wordgame` (mods), `!guess <word>` |
| Trivia | `trivia` | `!trivia` (mods), `!guess <letter>` |
| Guess the emote | `guess-emote` | `!emotegame` (mods), `!guess <name>` |
| Who's that Pokémon | `whos-that-pokemon` | `!whosthat` (mods), `!guess <name>` |

- **Limits**: each game has its own bet limits, per-viewer cooldown and plays
  per hour. A boss that escapes, a heist without enough crew, or a game you
  stop refunds what was paid in. A heist that was called off is followed by at
  most 30 seconds of rest. A refusal is said to the same viewer once in 30
  seconds.
- **Odds**: a heist, slots or fishing stake returns less than it cost on
  average, whatever the settings (the heist escape chance is capped to keep it
  so). When boss attacks cost points, a win pays an attacker at most 95% of
  what they spent.
- **A busy screen**: when many slots or fishing results are waiting, the rest
  are told in chat, several to a message.
- **Only one guessing game** runs at a time (they share `!guess`).
- **Prize wheel**: make wheels under **Prize Wheel**, with weights, colours and
  an action per entry (or for any result), or spin the entrants of the open
  raffle (`!enter`). Spin it with `!spin`, the dashboard, a Rewards Store item
  linked to an action with the `wheel.spin` step, or a Twitch channel-point
  reward (the wheel page creates the trigger; the title must match in full,
  in any case). Spins wait their turn. A raffle spin's winner is listed on the
  wheel page, and the linked action runs as that winner, with their name as its
  target.
- **Overlays**: add each as a 1920×1080 browser source. Sounds, volume and how
  long a result stays up are set on the Overlays page. Browsers may block
  sound until the source is interacted with; OBS plays it.
- **Platforms**: chat replies go to Twitch, YouTube and Kick. TikTok cannot be
  sent chat, so its viewers only see results on screen. Channel-point rewards
  are Twitch only.
- **Names on screen**: a name or guess caught by your auto-moderation word
  rules is not shown (the name becomes "A viewer"), and recently banned or
  timed-out viewers are left out of a raffle wheel. The word game never takes
  or draws slurs, hate words or sexual words.
- **Guess the emote** starts as a few large blocks and sharpens as time runs.
- **Where the material comes from**: trivia questions from the
  [Open Trivia Database](https://opentdb.com) (CC BY-SA 4.0); the word list is
  [ENABLE](https://sources.debian.org/src/scowl/6-2/r/enable/README) (public
  domain), filtered with [LDNOOBW](https://github.com/LDNOOBW/List-of-Dirty-Naughty-Obscene-and-Otherwise-Bad-Words)
  (CC BY 4.0) and [cuss](https://github.com/words/cuss) (MIT); Pokémon from [PokeAPI](https://pokeapi.co); emotes from your own
  list, or 7TV and BetterTTV. No artwork from any of these is stored in Croft.

## 24. Raid out, ad breaks, panic button, temporary VIP

Raid out, ad breaks, the panic button and temporary VIP each have a dashboard
page. They need Twitch permissions that an older connection does not have: if a
page says something is missing, **reconnect Twitch once** on the Platforms page. `core` reaches the `twitch` service at `TWITCH_URL`
(default `http://twitch:4001`, already set in docker-compose and the chart).

**Raid out** (Raid Out page). Pick a live channel you follow, or start a chat
vote (`!pick 1`). Croft starts the raid and posts your raid message for viewers
to copy. Twitch only; YouTube and Kick chat can vote too.

**Ad breaks** (Ad Breaks page). Chat messages are off until you switch them on.
Add `/overlays/ad-break` in OBS for the countdown. Actions can trigger on the
events `ad.warning`, `ad.begin` and `ad.end`. Twitch only.

**This is not an airport** (`/overlays/airport`). When somebody announces that they
are leaving, a mod types `!airport name` and a departures board sends them off.
`!airport off` takes it away early. The command is on from the start. Headline,
destinations and the time on screen (12 seconds) are on the Overlays page. Other
actions can show the board with the step `departure.show`.

**Panic button** (Panic Button page, or `!panic` / `!panic off` for mods once
you switch `!panic` on under Actions). Mutes alerts and TTS, turns on Shield
Mode and lists strangers from the wave: accounts that followed or posted the
repeated message and that Croft knows nothing else about. You tick who goes; the
default is a timeout, a permanent ban is a separate button, and **Undo removals**
lifts what Croft did (YouTube bans made permanent must be lifted in YouTube
Studio). Undo restores only what Croft changed and nobody changed since. The
automatic triggers (follow burst, repeated message) are off until you switch
them on, and wait after an incoming raid. Shield Mode and chat settings exist on
Twitch only; accounts can be removed on Twitch and YouTube.

`!pick`, `!panic` and `!checkvip` arrive switched off.

**Temporary VIP** (Temporary VIP page). Off until switched on. Give it through a
channel point reward (enter its title on the page) or through a Rewards Store
item linked to an action with the step `vip.grant`; use one or the other per
reward. Twitch only lets Croft refund channel points for rewards Croft itself
created, so for a reward you made by hand chat is told a mod should refund.
`!checkvip [@user]` shows the time left. Croft removes only VIPs it gave. One
limit: if you remove such a VIP by hand and add it again while Croft is not
running, Croft cannot tell and will remove it when the time is up.

## 25. Alerts, emote effects and shoutout card

**Sound in OBS.** Add each overlay as a Browser Source and tick **Control audio
via OBS** to mix its sound; without it the sound plays on the desktop audio
device. `?volume=50` on the URL overrides the volume.

**Alerts** (Dashboard → Alerts, overlay `/overlays/alert-box`). A type with no
variant looks as before. A variant has its own text, sound, picture or video,
style and minimum amount (for example 100, 1000 and 5000 bits). The highest
minimum reached wins; variants sharing it are picked at random. Upload files on
the Overlays page. Each type and variant has a Test button. For `gift` alerts
pick what the amount counts (TikTok coins, YouTube memberships or money). A gift
bomb is one alert, not one per recipient.

Blocked users are never shown. Types with a variant pass names and messages
through your auto-mod rules; built-in alerts do so once you switch on **Run
names and messages of the built-in alerts through auto-mod** in the alert-box
settings. Patreon alerts show the first name only.

**Emote effects** (`/overlays/emote-fx`): an emote combo counter and
`!kappagen` (arrives switched off, 30s cooldown, editable on the Commands page). Any action can start
an effect with the step `fx.start`, params `{ "effect": "confetti" }`
(`confetti`, `fireworks`, `hearts` or `kappagen`). Twitch and Kick send their
emotes; YouTube and TikTok do not send their own emote images, so only emoji and
7TV/BTTV/FFZ words count there.

**Shoutout card** (`/overlays/shoutout`): picture, last game and a clip, one
card at a time. Automatic shoutouts for raiders (off by default) are under
*shoutout settings* on the Overlays page. Add streamer friends on the Alerts page
by searching their display name; they have to have chatted once. A friend gets a
card with their first message of a stream. Use the step `shoutout.card` for a chat command. Clips and
last game are Twitch only. Twitch clip embeds need the overlay served from a
hostname with HTTPS (or `localhost`).

## 26. Subathon, goals, event list, labels and stream screens

All five are browser sources copied from **Overlays** in the dashboard, where their options are set.
They are transparent (the stream screens have their own background) and everything they count is
kept in Postgres, so it survives restarts.

| Source | What it shows | Options that matter |
|---|---|---|
| `subathon` | the countdown and the time just added | seconds per sub, gift, bits, tip, superchat and TikTok coins; maximum length |
| `goals` | follower, sub, bits and tip bars (all off until switched on) | targets, what you already have, joke mode, `?show=sub` |
| `event-list` | recent follows and support, as a list or a ticker | which kinds, how many, `?layout=ticker` |
| `labels` | one name, such as latest follower or top tipper | `?label=top-tipper`, this stream or all time |
| `screens` | starting soon, BRB or ending screen | `?screen=brb`, titles, social links, chat, background |

**Subathon.** Start, pause, resume, add and stop it on the **Subathon** page, or with
`!subathon start [time] | pause | resume | add 5m | stop` (mods). The clock is stored as an end
time, so it keeps running while a service is down. Each support event is counted once, and only
events that happen after the start add time.

**Countdown.** Set it on the **Stream screens** page or with `!countdown 10m` / `!countdown off`
(mods). Chat messages that an automod rule would act on are not shown on the screens.

**`!subathon` and `!countdown`** are added by the upgrade unless an action of that name exists.
They arrive **switched off**: enable them on the Actions page.

**What each platform reports.** Follows: Twitch, TikTok, Kick (not YouTube). Subs: Twitch, YouTube
members, Kick, Ko-fi and Patreon (not TikTok). Bits and raids: Twitch. Superchats: YouTube. Coins:
TikTok. Tips: Ko-fi, PayPal, StreamElements, DonorDrive, TITS and Throne. Viewers whose name
contains a blocked automod word are left off the screen; a ban hides that viewer's earlier entries,
a timeout hides them until it ends, and a deleted message leaves the lists.

**Currencies.** Tips and superchats are converted with the tip cup's rates
(`donation.currency.XXX` = how much of it makes one unit). The defaults are rough; edit them under
**Overlays**. A currency without a rate counts as nothing, adds no time, and is named on the
**Goals** page. A rate added later applies to new support only.

**PayPal names.** Donors are shown by first name, or as Anonymous (a switch on the PayPal card).

## 27. Highlight, Q&A, chat badges and screen toys

Everything here is off, closed or unused until you use it: `!highlight`, `!ask` and `!pixel` start
switched off. `!highlight` has its own button on the Highlight & Q&A page; opening Q&A or the
canvas switches `!ask` or `!pixel` on. If you already have a command of that name, yours is left
alone and you can give it the step yourself. Overlay URLs come from the Overlays page
(they carry your overlays token); their options are on the same page.

| Command | Who | What it does |
|---|---|---|
| `!highlight <viewer>`, or reply to a message with `!highlight` (Twitch) | mod | Shows that message large on `/overlays/highlight` |
| `!highlight off` | mod | Takes it down |
| `!ask <question>` | everyone | Adds to the question list while Q&A is open (at most 3 waiting each); silent when closed |
| `!pixel <column> <row> <colour>` | everyone | Paints one pixel while the canvas is open; silent when closed |
| `!pixel clear` | mod | Wipes the canvas |

**Highlight and Q&A** (dashboard page of the same name): click a recent message to show it, open or
close Q&A, and go through the questions one by one. Croft keeps the last 200 chat messages, for two
hours at most, to make this work. Automod rules apply to what can be shown, judged by the writer's
level; a question automod refuses is marked on the list.

**Moderation.** A deleted message, a timeout, a ban or `/clear` takes the message off the highlight
overlay and both chat boxes at once, on Twitch and YouTube. Kick reports bans and timeouts, but not
a single deleted message; TikTok reports nothing. Hide or remove those by hand. Removals are remembered for a day, so a later reply cannot
bring a message back. `/clear` leaves waiting questions on the list. Twitch moderation is read from chat itself, so no extra
permission is needed.

**Chat box looks.** Each chat box has a theme (`classic` is the old look; `?theme=neon` on the URL
overrides), your own badges (dashboard Chat Badges page; an action can hand one out with
`badge.grant`) and Twitch pronouns. Pronouns are off by default: when on, the overlays service asks
`pronouns.alejo.io` about each Twitch chatter and caches the answer for some hours. That needs
outbound HTTPS from the overlays service; `PRONOUNS_API_URL` points it elsewhere.

**Screen toys** (`/overlays/screen-toys`, full screen): make an action triggered by a reward (or a
command) with the step `toy.play`, for example `{"toy":"tomatoes","count":20}`. Toys: `tomatoes`,
`roses`, `bad-connection`, `barrel-roll`, `game-boy` (a handheld camera), `wasted`. All art and
sound is drawn and synthesised by Croft. With the OBS integration connected, `barrel-roll` also turns
a source (`sceneName` and `sourceName`) and `game-boy` shows a camera (`sourceName`). That starts
when the toy starts on screen, so the overlay has to be open. A turned source is put back where it
was, also after OBS or Croft restarted in the middle.

**Pixel canvas** (`/overlays/pixel-canvas`): open it on the Screen Toys page. A channel point reward
with text input and the step `pixel.paint` paints too. The picture is kept in the database.

## 28. Live captions and chat translation

Speech stays on your own hardware: the dashboard's **Captions** page records
your microphone and the `ai` service sends it to a speech-to-text server you
run (anything with the OpenAI `/v1/audio/transcriptions` API, e.g. LocalAI
with a Whisper model). The browser's cloud speech feature is never used.

- `STT_URL` — the speech-to-text server, required: the audio is never sent to
  the chat model's address just because one is set. `STT_API_KEY` is its key and
  `STT_MODEL` defaults to `localai/whisper-1`. The Captions page names the host
  the audio goes to.
- `TRANSLATE_MODEL` — the default translation model (a local one).
  `TRANSLATE_MODELS` lists others the Captions page may offer.
- Captions show as soon as you have spoken; the second language follows. Anything
  more than a few seconds late is dropped, so the first sentence after the speech
  model has been idle may be missing.
- Translating needs the AI provider of [§8](#8-ai-personas-optional); captions in
  the language you speak do not.
- The dashboard needs `AI_URL` (compose and the Helm chart set it).

Add `/overlays/captions` to OBS, open **Captions**, press start, and keep that
tab open while you stream. Browsers only give the microphone to `https://` or
`localhost` pages. Automatic chat translation is off until you switch it on.
TikTok cannot receive chat messages from Croft, so its translations appear on
the overlay. `!translate` without text takes the last message from the chat log,
so it needs **chat logging** (Settings page). Messages with links, or that auto-moderation would catch, are not
translated, and neither is a translation that would contain them.

## 29. Room lights (Home Assistant)

On **Room Lights**, enter the Home Assistant address and a long-lived access
token (Home Assistant profile page → Security), save, wait about 15 seconds,
then tick the lights Croft may use and the events that should light them. Each
effect remembers how the lights looked and puts them back, also after a restart.
A short effect during a longer one hands back to the longer one.
The `integrations` service must be able to reach Home Assistant, and the
dashboard needs `INTEGRATIONS_URL`.

## 30. Now playing

Add `/overlays/now-playing` to OBS. It is hidden while nothing plays. Sources:

- **Tuna** (OBS plugin): turn on its web server, then enter
  `http://localhost:1608/` as the Tuna address in the overlay's settings.
- **Anything that can POST**: create a player token on the **Now Playing**
  page (it is shown once); the page shows the address and body.
- **ListenBrainz-compatible players** (Navidrome, multi-scrobbler): use the
  ListenBrainz address shown on the same page and the player token.
- **Navidrome / Subsonic** or a **ListenBrainz server**: Croft asks it every
  few seconds.
- **Spotify**: create your own app at developer.spotify.com, add the redirect
  URI shown on the page, save the client ID and secret, then **Connect Spotify**.

## 31. Game effects

Viewers pay to change the game while you play. Everything is off until you switch it on. How it works
inside: [GAME-EFFECTS.md](GAME-EFFECTS.md).

**Minecraft (Java Edition server)**

1. In `server.properties`: `enable-rcon=true` and a long `rcon.password`. Do not open the RCON port to
   the internet; only the `integrations` service has to reach it.
2. Dashboard → Integrations → Minecraft (RCON): host, port, password, enable.
3. Dashboard → Game Effects: add Minecraft with your exact Minecraft name, press **Check connection**,
   then **Try it** on an effect.
4. Set prices, cooldowns and limits. Switch **Game effects** on.
5. Dashboard → Commands: switch on `!effect` and `!pausefx`.
6. Add the overlay `/overlays/game-effects` in OBS.

The viewer menu and the guest invite links are pages of `public-api`. They need an address that can be
reached from outside; until you have one, viewers use `!effect` in chat and guests join without an invite.

A single-player world has no console. Play on a (local) server, or use a mod with the mod link.

**Other games**

- **Factorio**: start the server with `--rcon-port` and `--rcon-password`, add it under Integrations →
  Game server (RCON), then add the game. Its effects use Lua commands, which switch achievements off
  for that save.
- **Celeste, Stardew Valley** and other single-player games: the key press helper in the
  [desktop app](../packages/electron-overlay/README.md#key-press-helper).
- **A game with a mod**: [GAME-MOD-PROTOCOL.md](GAME-MOD-PROTOCOL.md).
- **Another server console**: add "Another game with a server console" and write your own effects.
- Online games with anti-cheat are not supported: this could get you banned.

**What viewers pay with** is set per effect: loyalty points, bits, a tip or Super Chat, a channel point
reward (its exact title; make the reward on the Rewards page, only then can Croft give the points
back), a TikTok gift, new subs or gift subs. With bits and tips the viewer writes the effect's name at
the start of the message, or after `!effect`.

When the game does not confirm an effect, points and channel points are given back. Bits, tips and subs
cannot be given back by Croft; the viewer gets loyalty points instead, at the rate you set, and chat
says so.

**The viewer menu** is `<public-api address>/effects/menu`. Fill that address in under Game Effects →
Rules. Signing in there needs the viewer Twitch app of `public-api` (`TWITCH_VIEWER_*`).

**Playing with a guest streamer**

1. Once: in the [Twitch developer console](https://dev.twitch.tv/console/apps), add
   `<public-api address>/guest/callback` to the redirect URLs of your own Twitch app (the one from [§4](#4-connect-twitch)).
2. Game Effects → Guests: add their channel and their name in the game. From now on their chat can use
   `!effect`, and their bits count.
3. For their subs and channel points: **Make invite link** and send it to them. It works once and only
   for their account. For channel points they make a reward with the same title as yours.
4. Choose whether effects hit you, the guest, or both.

The session ends when the stream has been offline for 10 minutes, when you end it, or when the guest
stops it on their own page. Then their sign-in is revoked and everything about them is deleted, unless
you saved them as a regular. Croft cannot give a guest channel's points back; those viewers get loyalty
points instead.

## 32. A website for your viewers

A website of your own can use `public-api` (viewer menu, points, store, song queue, commands).

- **Address.** `public-api` can share the dashboard's address: send only `/effects`, `/guest`, `/auth/twitch`,
  `/auth/logout`, `/me`, `/leaderboard`, `/store`, `/songqueue` and `/chat-commands` to it, as whole path parts,
  and everything else to the dashboard. `/chat-commands` is the public list of
  commands (`/commands` is a dashboard page): only what viewers can use, so no disabled or moderator commands.
- **Public reads** (`/effects`, `/leaderboard`, `/store`, `/songqueue`, `/chat-commands`): call them straight
  from the browser. Set `PUBLIC_API_ORIGINS` to your site's exact origin, for example `https://www.example.com`.
- **Signed-in calls** (`/me`, buying an effect, redeeming, requesting a song): the session cookie is
  `SameSite=Lax`, so a browser does not send it from another site. Let your website pass `/api/...` on its own
  domain through to `public-api`, without the `/api`, and call that. Set `TWITCH_VIEWER_REDIRECT_URI` (and the
  redirect URL of the viewer Twitch app) to `https://www.example.com/api/auth/twitch/callback`. The pass-through
  must also change the cookie path `/auth/twitch` to `/api/auth/twitch`, or signing in ends with "Invalid or
  expired OAuth state". Start signing in at `/api/auth/twitch/login?redirect=<full address of your page>`.
- **Request limit.** 60 requests a minute per visitor address. Behind a reverse proxy set `TRUST_PROXY=true`, but
  only when that proxy overwrites `X-Forwarded-For`. Calls through your website's pass-through all come from the
  website's address and share one limit, so settle that (`PUBLIC_API_RATE_LIMIT_MAX`) before you switch signing in on.
  Compose does not pass these two on from `.env`: add them to the `environment:` of `public-api`. In the
  Helm chart they are `trustProxy` and `rateLimit.max`.

Without `TWITCH_VIEWER_*` everything else works and `/auth/twitch/login` answers 503.

## Troubleshooting

- **A service refuses to start, complaining about a missing env var.**
  `NODE_ENV=production` enforces `SECRETS_KEY`/`SERVICE_TOKEN`/
  `CORE_WS_TOKEN` at boot (see `packages/shared/src/http-auth.ts`). Either
  set them or switch to `NODE_ENV=development` for local work.
- **OAuth redirect URI mismatch.** The URIs shown on the dashboard's
  Platforms page are derived from `DASHBOARD_PUBLIC_URL`, or from the address
  you opened the dashboard at when that is blank — set it in `.env` to your real dashboard origin before registering the Twitch/Google app, or
  the redirect URI you register won't match what's sent.
  `docker compose logs -f dashboard`
- **"Log in with Twitch/YouTube" fails but Platforms page's Authorize button
  works.** You only registered the connect-callback redirect URI. Register
  the *second* one shown on the Platforms page too
  (`/api/auth/twitch/callback` / `/api/auth/youtube/callback`) — see §4/§5
  above.
- **YouTube quota errors.** Each Google Cloud project has its own daily
  quota; if you're hitting limits, move the bot account to a separate
  project (see [§5](#5-connect-youtube)).
- **The `midi` addon fails with `ERR_DLOPEN_FAILED`.** Only relevant if you
  run `packages/integrations` outside the provided Dockerfiles — the addon ships
  prebuilt but needs the ALSA library (`alsa-lib` on Alpine) at runtime; the
  Dockerfile already installs it.
- **Health checks:** every service exposes `GET /health` (the dashboard
  `GET /api/health`), and all but the dashboard `GET /ready`, which also checks
  what the service depends on. `docker compose ps` shows health status, or curl
  `http://localhost:<port>/health` directly (ports are in `docker-compose.yml`).

## Viewers: check-in, lurk, ranks and walk-ons

Set up on the dashboard's **Check-in & Ranks** page. Everything is off after an install or upgrade;
each **Turn on** button enables the matching actions (also visible on the Actions page, where you
can change cooldowns and permissions).

| Feature | What viewers do | Overlay |
|---|---|---|
| Daily check-in | `!checkin` or a channel point reward, once per stream | `stamp-card` |
| Lurk | `!lurk`; their next message says how long they were away | `lurkers` |
| Ranks | `!rank` | `viewer-podium` (top three of the month) |
| Walk-ons | a chosen viewer's first chat of a stream | `walk-on` |

- A **stream** is everything that overlaps: two platforms at once count once, and a restart or
  dropped connection within 30 minutes is the same stream. Streaks count streams in a row, not days.
- **Channel point check-in** is Twitch only: create the reward in Twitch and enter its exact title.
  Pause it while offline, or viewers spend points without checking in.
- **Viewer of the month** resets on the 1st, Pacific time. Points count what was earned (watching and
  bonuses), not spending, gifts or gambling.
- **Watched hours** are counted from this version on; see *Watch-time loyalty accrual* for how each
  platform is counted.
- **Streaks** count the streams on the viewer's own platform: a Twitch-only stream does not break a
  YouTube viewer's streak.
- **Walk-ons** are set by picking someone Croft has already seen chat.
- **Chat replies** do not reach TikTok. **Kick** reports going live through its webhooks (see
  go-live posts); without them Kick viewers can check in, walk on or earn watch time only while you
  are also live on another platform.
- **Walk-on files** are uploaded on the Overlays page (png, jpg, gif, webp, mp3, wav, ogg).
- **Hidden viewers** (bots, blocked people) and anything tripping an auto-moderation word rule are
  never shown on screen.

Add each overlay to OBS as a 1920×1080 browser source.
