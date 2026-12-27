# REST API Reference

Every backend service exposes a small Express REST API on its own port
(see [Environment Variables](Environment-Variables) for the port list).
All are internal-network APIs except `dashboard` (the browser-facing UI)
and `public-api` (deliberately internet-facing, see below).

## Auth model

Shared middleware (`packages/shared/src/http-auth.ts`), used by every
service except `public-api` (which has its own cookie-session auth for
viewers) and `integrations` (whose webhook receivers need per-integration
signature checks, not a fixed Bearer token — see below):

- Every route requires `Authorization: Bearer <SERVICE_TOKEN>` **except**
  `/health` and any path a service explicitly marks public (an entry ending
  in `/` matches as a prefix — e.g. `/audio/` matches
  `/audio/<filename>`, needed for static file serving where a browser
  `<audio>`/`<img>` tag fetches directly and can't attach a header).
- Comparison is constant-time (`timingSafeEqual`), not a plain `===`.
- **Fails closed**: with `NODE_ENV=production` and no token configured, the
  service refuses to start rather than quietly running open.

`integrations`' webhook routes (`/integrations/<name>/webhook`) are the
public-path carve-out that needs a *pattern*, not an exact-path allowlist —
see `packages/integrations/src/index.ts`. Each one verifies its own
signature/secret/token from that integration's config instead (Ko-fi's
`verificationToken`, Patreon's `webhookSecret`, etc. — see
[Integrations](Integrations)).

## `core` (default port 4000)

The action engine's API — see [Actions and Triggers](Actions-and-Triggers).

| Method | Path | Notes |
|---|---|---|
| GET | `/health` | public |
| GET | `/actions` | list all actions |
| POST | `/actions` | create |
| GET | `/actions/:id` | |
| POST | `/actions/:id` | update name/enabled |
| DELETE | `/actions/:id` | |
| GET | `/actions/:id/trigger` | includes `scheduled` sub-object for timer triggers |
| PUT | `/actions/:id/trigger` | rejects regex condition clauses that look catastrophically backtracking |
| GET | `/actions/:id/steps` | |
| PUT | `/actions/:id/steps` | replaces the full ordered step list |
| POST | `/actions/:id/test-fire` | runs the action against a synthetic event, `body.data` becomes the event's `data` |
| GET | `/variables` | |
| DELETE | `/variables/:id` | |
| GET | `/variables/:scope/:key` | `scope` is `global` or `user`; pass `?userId=` for `user` scope |
| PUT | `/variables/:scope/:key` | |
| GET | `/loyalty/leaderboard` | `?limit=` |
| GET | `/loyalty/:platform/:userId` | balance |
| GET | `/loyalty/:platform/:userId/history` | `?limit=`, reads the ledger |
| POST | `/loyalty/:platform/:userId/adjust` | `body.delta` (non-zero) |
| GET | `/store` | redemption store items |
| POST | `/store/:itemId/redeem` | `body: { platform, userId, username }` |
| GET | `/songqueue` | |
| POST | `/songqueue` | `body: { platform, userId, username, query }`, cooldown-gated |
| GET | `/queue` | game queue entries + config — see [Game Queue](Game-Queue) |
| POST | `/queue/next` | pops the next entry |
| POST | `/queue/remove` | `body: { username }` |
| POST | `/queue/clear` | |
| POST | `/queue/config` | `body: { maxSize }` |
| GET | `/action-steps` | every registered action-step manifest — what the Dashboard's Actions editor uses to populate available step types |
| GET | `/plugins` | rows from the `plugins` table |

## `twitch` (default port 4001)

| Method | Path | Notes |
|---|---|---|
| GET | `/health` | public |
| GET | `/rewards` | Twitch channel-point rewards this install manages |
| POST | `/rewards` | creates via Twitch's Helix API, then stores locally |
| PUT | `/rewards/:id` | 409 if no streamer account connected yet |
| DELETE | `/rewards/:id` | |
| POST | `/rewards/:id/redemptions/:redemptionId` | fulfill/refund a specific redemption |
| GET | `/clips?limit=<n>` | Twitch's own clips for this broadcaster, for the `clips` overlay (see [Overlays](Overlays)) |

## `youtube` (default port 4002) / `tiktok` (default port 4003)

Both expose only `GET /health` — no other management surface; configuration
happens entirely through platform account connection (dashboard) rather
than a service REST API.

## `kick` (default port 4009)

⚠️ Built against Kick's published API docs, **not verified against a live
Kick developer account** — see [Connecting Kick](Connecting-Kick). Unlike
`twitch`/`youtube`, this isn't an admin API — it's a webhook receiver plus
health checks; there's no `/rewards`-style management surface today.

| Method | Path | Notes |
|---|---|---|
| GET | `/health` | public |
| GET | `/ready` | public — 503 if Postgres or Redis isn't reachable, used for k8s readiness probes |
| POST | `/webhook` | Kick's event delivery endpoint — verifies an RSA-SHA256 signature against Kick's published public key, dedupes via Redis (`kick:webhook:seen:<messageId>`, 24h TTL), normalizes into `StreamEvent`s |

## `integrations` (default port 4004)

| Method | Path | Notes |
|---|---|---|
| GET | `/health` | public |
| GET | `/integrations` | list configured integrations + enabled state, plus each one's `connected` status and (if applicable) a `lastError` string — the same data the Dashboard's Integrations page shows as a connection-error hint |
| PUT | `/integrations/:name/config` | update one integration's config (encrypted fields per its `secretFields`) |
| POST/GET | `/integrations/:name/webhook` | one per webhook-driven integration (kofi, patreon, streamelements, throne) — public, own signature check, not `SERVICE_TOKEN` |

## `tts` (default port 4005)

| Method | Path | Notes |
|---|---|---|
| GET | `/health` | public |
| GET | `/queue` | current playback queue state |
| DELETE | `/queue/:id` | remove a queued item |
| POST | `/queue/skip` | skip whatever's playing |
| GET/POST | `/sfx` | list / upload SFX files |
| GET/POST | `/voices` | list / create per-user voice profiles |
| DELETE | `/voices/:id` | |
| GET/POST | `/settings` | default engine, chat-TTS gating, cost controls |
| POST | `/settings/credentials/:engine` | `:engine` is one of `elevenlabs`, `azure`, `google` — write-only, never echoed back |
| GET | `/audio/:filename` | public path prefix (`/audio/`) — browser `<audio>` tags fetch this directly |
| GET | `/sfx-files/:filename` | public path prefix (`/sfx-files/`), same reason |

## `ai` (default port 4006)

| Method | Path | Notes |
|---|---|---|
| GET | `/health` | public |
| GET | `/engine/status` | whether a provider is configured/reachable |
| GET/POST | `/personas` | list / create |
| GET/POST | `/personas/:id` | fetch / update |
| DELETE | `/personas/:id` | |
| POST | `/personas/:id/test` | one-off prompt, bypasses normal trigger paths |
| GET | `/personas/:id/memory` | list scope buckets |
| GET | `/personas/:id/memory/:scopeKey` | one bucket's history |
| DELETE | `/personas/:id/memory/:scopeKey` / `/personas/:id/memory` | clear one bucket / everything |

## `overlays` (default port 4007)

| Method | Path | Notes |
|---|---|---|
| GET | `/health` | public |
| GET | `/streamtool.js` | public — the client-side overlay helper script |
| GET | `/overlays` | list currently-connected overlay names |
| POST | `/overlays/:name/test` | requires `OVERLAYS_TOKEN` — push a test event to a named overlay |
| GET/POST | `/overlays/tip-cup/config` | POST requires `OVERLAYS_TOKEN` |
| GET | `/overlays/tip-cup/total` | |
| POST | `/overlays/tip-cup/reset` | requires `OVERLAYS_TOKEN` |
| GET | `/overlays/clips/pool?orientation=<horizontal\|vertical>` | merged Twitch + local-upload clip pool |
| GET | `/overlays/clips/uploads` | list locally-uploaded clips |
| POST | `/overlays/clips/uploads` | requires `OVERLAYS_TOKEN` — multipart upload (`file`, `name`, `orientation`) |
| DELETE | `/overlays/clips/uploads/:id` | requires `OVERLAYS_TOKEN` |
| GET | `/overlays/clips/files/:filename` | public — static-serves an uploaded clip's video file |
| GET | `/overlays/credits/snapshot` | all-time points + this session's top chatters/recent supporters |
| POST | `/overlays/credits/config` | requires `OVERLAYS_TOKEN` — section sizes / scroll speed |
| GET | `/overlays/queue/state` | current game queue + max size — see [Game Queue](Game-Queue) |
| GET | `/overlays/bingo/board` | current bingo board snapshot, 404 if none active |
| GET | `/overlays/raffle/state` | current open raffle snapshot, 404 if none open |
| GET | `/overlays/poll/state` | current open poll snapshot, 404 if none open |
| GET | `/emotes.js` | public — shared 7TV/BTTV/FFZ client-side emote helper, used by `chat-box`/`chat-box-horizontal` |
| GET | `/overlays/:name`, `/overlays/:name/:asset` | serves a built-in overlay page/asset |
| GET | `/overlays/user/:name`, `/overlays/user/:name/:asset` | serves a user (custom) overlay from the `plugins`-style volume — see [Overlays](Overlays) |

Serving overlay HTML/assets isn't gated by `SERVICE_TOKEN` the same way as
the JSON API above — OBS browser sources load these directly, same
public-path reasoning as `tts`'s `/audio/`.

## `public-api` (default port 4008)

The one deliberately internet-facing service — see
[Installation: Kubernetes](Installation-Kubernetes). Auth here is a viewer
session cookie (issued after Twitch OAuth login), not `SERVICE_TOKEN` —
this service talks to `core` using `SERVICE_TOKEN` as a *client*, it
doesn't require it from its own callers.

| Method | Path | Notes |
|---|---|---|
| GET | `/health` | public |
| GET | `/auth/twitch/login` | starts viewer OAuth (separate, identity-only Twitch app — see `TWITCH_VIEWER_*` in [Environment Variables](Environment-Variables)) |
| GET | `/auth/twitch/callback` | |
| POST | `/auth/logout` | |
| GET | `/me` | current viewer session |
| GET | `/me/points` | viewer's own loyalty balance |
| GET | `/me/history` | viewer's own ledger history |
| GET | `/leaderboard?limit=` | proxies `core`'s `/loyalty/leaderboard` |
| GET | `/store` | proxies `core`'s `/store`, without `linkedActionId` |
| POST | `/store/:itemId/redeem` | on behalf of the logged-in viewer |
| GET/POST | `/songqueue` | viewer-facing song request front door |
| GET | `/commands`, `/chat-commands` | the commands viewers can use, from `core`'s `/commands/public` — `{command, actionName, description, cooldownMs, cooldownScope, userLevel, platforms}[]`. Left out: disabled commands, commands for moderators or the broadcaster, commands of games that are off, and any whose level is not certain (an OR, a variable, a regex). This is *not* the redemption store (`/store`) — commands and store items are separate concepts, don't conflate them in a client |

Note: `GET /me` returns **401 JSON** (`{error: "Not signed in."}`), not a
200 with a null body, when there's no viewer session — check the status
code, not just try to parse the body. `GET /leaderboard`, `/store`,
`/songqueue`, and `/commands` are cached (`PUBLIC_API_CACHE_TTL_MS`,
default 20s); `/me`, `/me/points`, `/me/history` are never cached. All
routes are rate-limited (`PUBLIC_API_RATE_LIMIT_MAX` per
`PUBLIC_API_RATE_LIMIT_WINDOW_MS`, default 60 req/60s per IP; a 429 carries
a `retry-after` header) since this is the one surface reachable by an
anonymous internet client. Cross-origin credentialed requests (a separate
site calling this with `fetch(..., {credentials: 'include'})`) only work if
that site's exact origin is listed in `PUBLIC_API_ORIGINS` — see
[Environment Variables](Environment-Variables). See
[Example: Public API Website](Example-Public-API-Website) for a full
worked client.
