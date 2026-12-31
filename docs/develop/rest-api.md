# REST API Reference

Every backend service exposes a small Express REST API on its own port
(see [Environment Variables](../install/environment-variables.md) for the port list).
All are internal-network APIs except `dashboard` (the browser-facing UI)
and `public-api` (deliberately internet-facing, see below).

## Auth model

Shared middleware (`packages/shared/src/http-auth.ts`), used by `core`,
`twitch`, `tts` and `ai`:

- Every route requires `Authorization: Bearer <SERVICE_TOKEN>` **except**
  `/health`, `/ready` and any path a service explicitly marks public (an
  entry ending in `/` matches as a prefix — e.g. `/audio/` matches
  `/audio/<filename>`, needed for static file serving where a browser
  `<audio>`/`<img>` tag fetches directly and can't attach a header).
- Comparison is constant-time (`timingSafeEqual`), not a plain `===`.
- **Fails closed**: with `NODE_ENV=production` and no token configured, the
  service refuses to start rather than quietly running open.

The other services:

- `integrations` also requires `SERVICE_TOKEN`, through its own middleware
  (`packages/integrations/src/auth.ts`), because its webhook routes
  (`/integrations/<name>/webhook`) are a public-path carve-out that needs a
  *pattern*, not an exact-path allowlist. Each one checks its sender itself
  instead (Ko-fi's `verificationToken`, Patreon's `webhookSecret`, etc. — see
  [Integrations](../features/integrations.md)). Without a `SERVICE_TOKEN` it starts, but
  every route except `/health`, `/ready` and the webhooks answers 503.
- `overlays` does not use `SERVICE_TOKEN`. Its protected routes take
  `OVERLAYS_TOKEN`, as `Authorization: Bearer <token>` or `?token=<token>`.
  It refuses to start in production without one.
- `kick`, `youtube` and `tiktok` have no bearer token: they only have health
  checks, and Kick's signed webhook.
- `public-api` has its own cookie session for viewers, see below.

`/health` says the process is up. `/ready` answers 503 while something the
service needs (Postgres, Redis, or `core` for `public-api`) can't be reached.

## `core` (default port 4000)

The action engine's API — see [Actions and Triggers](../features/actions-and-triggers.md).

Rate-limited per client IP: `CORE_RATE_LIMIT_MAX` requests per
`CORE_RATE_LIMIT_WINDOW_MS` (default 600 per 60s), then 429 with a
`retry-after` header. `/health` and `/ready` don't count. A body that doesn't
fit gives 400 with `{ error, details }`.

| Method | Path | Notes |
|---|---|---|
| GET | `/health`, `/ready` | public |
| GET | `/actions` | list all actions |
| POST | `/actions` | create — `body: { name, enabled? }` |
| GET | `/actions/:id` | |
| POST | `/actions/:id` | update — `body: { name?, enabled?, description? }` |
| DELETE | `/actions/:id` | |
| GET | `/actions/:id/trigger` | `null` if there is none; includes `scheduled` sub-object for timer triggers |
| PUT | `/actions/:id/trigger` | `body: { triggerType?, conditionTree?, cooldownMs?, cooldownScope?, intervalMs?, cronExpr? }` — `triggerType` is `event` or `timer`; `cronExpr` is in UTC unless it starts with `CRON_TZ=Area/City `; rejects regex condition clauses that look catastrophically backtracking |
| GET | `/actions/:id/steps` | |
| PUT | `/actions/:id/steps` | replaces the full ordered step list — `body: { steps: [{ stepType, params }] }` |
| POST | `/actions/:id/test-fire` | runs the action against a synthetic event, `body.data` becomes the event's `data` |
| GET/PUT | `/actions/:id/queue` | the queue the action runs in — `body: { queue }`, `null` for none |
| PUT | `/actions/:id/timer-rule` | `body: { onlyWhenLive, minChatLines }` |
| GET | `/action-runs` | run history — `?actionId=`, `?status=`, `?limit=` (default 100, at most 500) |
| POST | `/action-runs/:id/rerun` | runs it again with the same event; 409 if a step would move points a second time |
| DELETE | `/action-runs/queued` | clears waiting runs, `?queue=` for one queue |
| GET/PUT | `/action-history/settings` | `body: { keepDays }` |
| GET | `/commands` | every chat command derived from the actions, disabled ones included |
| GET | `/commands/public` | only what a viewer can use — what `public-api` serves |
| GET | `/theme` | the host's colours: `primary`, `secondary`, `accent`, `dark` |
| GET | `/event-types` | the event types that are written to the event log |
| GET | `/variables` | |
| DELETE | `/variables/:id` | |
| GET | `/variables/:scope/:key` | `scope` is `global` or `user`; pass `?userId=` for `user` scope |
| PUT | `/variables/:scope/:key` | `body: { value, userId? }` |
| GET | `/counters` | with their current values |
| POST | `/counters` | `body: { name, resetOnGameChange? }` |
| DELETE | `/counters/:id` | |
| POST | `/counters/:id/adjust` | `body.delta` (non-zero) |
| POST | `/counters/:id/reset` | |
| GET | `/loyalty/leaderboard` | `?limit=` (default 10) |
| GET | `/loyalty/:platform/:userId` | balance |
| GET | `/loyalty/:platform/:userId/history` | `?limit=` (default 25), reads the ledger |
| POST | `/loyalty/:platform/:userId/adjust` | `body.delta` (non-zero), optional `body.username` |
| GET | `/store` | enabled redemption store items |
| POST | `/store/:itemId/redeem` | `body: { platform, userId, username }` |
| GET | `/songqueue` | |
| POST | `/songqueue` | `body: { platform, userId, username, query }` — `query` is a YouTube link; plays it; cooldown-gated (429) |
| GET | `/queue` | game queue entries + config — see [Game Queue](../features/game-queue.md) |
| POST | `/queue/next` | pops the next entry |
| POST | `/queue/remove` | `body: { username }` |
| POST | `/queue/clear` | |
| POST | `/queue/config` | `body: { maxSize }` |
| POST | `/stream/title` | sets the title on every connected platform — `body: { title, game?, verticalTitle?, createIfNone?, createVertical?, broadcastId?, startAt?, privacy? }` |
| POST | `/stream/youtube/refresh` | reads the YouTube broadcasts and stream keys again |
| GET | `/action-steps` | every registered action-step manifest — what the Dashboard's Actions editor lists as available step types |
| GET | `/plugins` | rows from the `plugins` table |

Raffles and polls (one of each can be open at a time, opening a second gives
409; closing or cancelling without an open one gives 404). Each of these is
announced in chat and shown on the overlay. With `durationSeconds` it closes by
itself:

| Method | Path | Notes |
|---|---|---|
| GET | `/raffles/open` | `{ raffle, entries }`, `raffle` is `null` if none is open |
| POST | `/raffles` | `body: { name?, winnerCount?, subMultiplier?, entryCost?, durationSeconds? }` |
| POST | `/raffles/open/close` | draws the winners |
| POST | `/raffles/open/cancel` | |
| GET | `/raffles/history` | |
| GET | `/polls/open` | `{ poll, votes }` |
| POST | `/polls` | `body: { question?, options, subMultiplier?, durationSeconds? }`, at least two options |
| POST | `/polls/open/close` | returns the totals |
| POST | `/polls/open/cancel` | |
| GET | `/polls/history` | |

Points games, prize wheels and screen games. `:game` under `/games` is
`wheel`, `boss`, `heist`, `slots`, `fishing`, `word`, `trivia`, `emote` or
`pokemon`; under `/screen-games` it is `catch`, `drop` or `avatars`:

| Method | Path | Notes |
|---|---|---|
| GET | `/games` | settings of every game + the running rounds |
| PUT | `/games/:game` | `body: { enabled?, values?, emotes? }` |
| POST | `/games/:game/start` | the guessing games and `boss` (`body.name`); the others are started from chat (409) |
| POST | `/games/:game/cancel` | |
| GET/POST | `/wheels` | list / create — `body: { name, source, entries, actionId }` |
| PUT/DELETE | `/wheels/:id` | |
| POST | `/wheels/:id/spin` | |
| GET | `/wheels/winners` | the last 10 raffle-wheel winners |
| GET | `/screen-games/catch`, `/screen-games/drop`, `/screen-games/avatars` | settings, what is on now, and blocked viewers |
| GET | `/screen-games/catch/pokedex/:platform/:userId` | what one viewer caught |
| POST | `/screen-games/catch/spawn` | 409 if the game is off or one is already out |
| PUT | `/screen-games/:game/settings` | |
| POST | `/screen-games/blocks` | `body: { platform, viewer }` |
| GET | `/voice/triggers` | the voice triggers |
| POST | `/voice/triggers` | adds one — `body: { name, mode: 'anywhere' \| 'word' \| 'exact', words: [{ value, forms }], exceptions?, cooldownSeconds?, enabled?, actionId }` |
| PUT | `/voice/triggers/:id` | changes one — the whole body again |
| DELETE | `/voice/triggers/:id` | deletes one |
| POST | `/voice/test` | which triggers a sentence would run — `body: { text }` |
| POST | `/voice/heard` | runs them |
| POST | `/viewers/remove` | takes a viewer off everything Croft shows or says — `body: { platform, userId?, username? }`; undone by deleting their block |
| DELETE | `/screen-games/blocks/:id` | |

Highlight, Q&A, chat badges and screen toys:

| Method | Path | Notes |
|---|---|---|
| GET | `/chat-features/commands` | the chat commands of these features and whether they are on |
| POST | `/chat-features/commands/:command` | `body: { enabled }` |
| GET | `/chat/recent` | the last 50 messages |
| GET/POST/DELETE | `/highlight` | the message on screen; POST `body: { id }` shows one from `/chat/recent` |
| GET/DELETE | `/questions` | list / clear all |
| POST | `/questions/next` | shows the next question |
| POST | `/questions/:id/show` | |
| DELETE | `/questions/:id` | |
| GET/POST | `/chat-badges` | list / create — `body: { name, symbol?, colour?, image? }` |
| DELETE | `/chat-badges/:id` | |
| POST/DELETE | `/chat-badges/grants` | `body: { badge, platform, username }` |
| POST | `/toys/play` | test on the overlay only — `body: { toy, count?, seconds?, title? }` |
| DELETE | `/pixels` | clears the pixel canvas |

Twitch tools. A refusal gives 409 and a failure at Twitch 502, both with an
`error` to show:

| Method | Path | Notes |
|---|---|---|
| GET/PUT | `/twitch-tools/settings/:feature` | `ads`, `raid`, `panic` or `vip` |
| GET | `/raid-out` | state, settings and scopes |
| GET | `/raid-out/live` | followed channels that are live |
| POST | `/raid-out/raid` | `body: { login }` |
| POST | `/raid-out/vote` | chat vote, `body: { logins? }` |
| POST | `/raid-out/cancel` | |
| GET | `/ad-breaks` | |
| GET/POST | `/panic` | state / switch it on |
| POST | `/panic/undo` | `body: { force? }` |
| POST | `/panic/remove` | `body: { ids, action? }` — `timeout` (default) or `ban` |
| POST | `/panic/lift` | takes those timeouts and bans back |
| GET | `/temp-vips` | |
| POST | `/temp-vips/:id/remove` | |
| POST | `/temp-vips/:id/extend` | `body: { minutes }` |
| GET | `/channel-rewards` | the Twitch channel-point rewards Croft made |
| POST | `/channel-rewards` | `body: { title, cost, prompt?, backgroundColor?, enabled?, cooldownSeconds?, autoFulfill? }`. Switched off and completed by itself unless you say otherwise |
| PUT | `/channel-rewards/:id` | `body: { enabled }` |
| DELETE | `/channel-rewards/:id` | removes it on Twitch too |

Game effects:

| Method | Path | Notes |
|---|---|---|
| GET | `/game-effects` | everything the dashboard page shows |
| PUT | `/game-effects/settings` | |
| POST | `/game-effects/pause` | `body: { paused }` |
| POST | `/game-effects/games` | `body: { packId, name?, connectorRef?, playerName? }` |
| PUT/DELETE | `/game-effects/games/:id` | DELETE gives 409 while effects are waiting or running |
| POST | `/game-effects/games/:id/check` | tests the connection to the game |
| POST | `/game-effects/games/:id/token` | new token for a mod or the key press helper, shown once |
| POST | `/game-effects/games/:id/import` | adds the effects a connected mod announced |
| POST | `/game-effects/games/:id/effects` | adds your own effect — `body: { key, name, definition, ... }` |
| PUT/DELETE | `/game-effects/effects/:id` | |
| POST | `/game-effects/effects/:id/test` | |
| POST | `/game-effects/requests/:id/cancel` | |
| DELETE | `/game-effects/blocks/:id` | |
| POST | `/game-effects/guests` | `body: { login, playerName?, regular? }` |
| PUT | `/game-effects/guests/:id` | `body: { playerName?, regular? }` |
| POST | `/game-effects/guests/:id/invite` | `body: { hours }` (1 to 168) |
| POST | `/game-effects/guests/:id/end` | `body: { forget }` |
| GET | `/game-effects/menu` | used by `public-api`, as are the five below |
| POST | `/game-effects/ask` | `body: { platform, userId, username, displayName?, effectId, choice?, requestKey }` |
| POST | `/game-effects/invite/read`, `/game-effects/invite/accept` | the token in the body is the guest's permission |
| POST | `/game-effects/guest-page/read`, `/game-effects/guest-page/stop` | same |

## `twitch` (default port 4001)

Everything that talks to Twitch gives 409 if no streamer account is
connected yet.

| Method | Path | Notes |
|---|---|---|
| GET | `/health`, `/ready` | public |
| GET | `/rewards` | Twitch channel-point rewards this install manages |
| POST | `/rewards` | creates via Twitch's Helix API, then stores locally — `body: { title, cost, prompt?, isUserInputRequired?, backgroundColor?, enabled?, cooldownSeconds?, autoFulfill?, linkedActionId? }`. Refused by Twitch: 502 with its reason |
| PUT | `/rewards/:id` | `body: { title?, cost?, prompt?, enabled?, backgroundColor?, linkedActionId? }` |
| DELETE | `/rewards/:id` | |
| POST | `/rewards/:id/redemptions/:redemptionId` | `body.status`: `fulfilled` fulfills the redemption, anything else refunds it |
| GET | `/clips?limit=<n>` | Twitch's own clips for this broadcaster (default 20, at most 100), for the `clips` overlay (see [Overlays](../features/overlays.md)) |
| GET | `/users/:id/avatar` | `{ url }` of a profile picture |
| GET | `/shoutout/:login` | channel info for the shoutout card |

Under `/tools` are the calls `core`'s Twitch tools make. A refusal by Twitch
gives 502, no answer from Twitch 504.

| Method | Path | Notes |
|---|---|---|
| GET | `/tools/followed-live` | |
| GET | `/tools/users/:login` | |
| POST/DELETE | `/tools/raid` | start (`body: { toId }`) / cancel |
| GET | `/tools/ads` | next ad and its length |
| GET/PUT | `/tools/shield` | `body: { active }` |
| GET/PATCH | `/tools/chat-settings` | `emoteOnly`, `followerOnly`, `followerOnlyMinutes`, `subscriberOnly`, `slow`, `slowSeconds`, `uniqueChat` |
| POST | `/tools/ban` | `body: { userId, reason?, durationSeconds? }` — with a duration it is a timeout |
| DELETE | `/tools/ban/:userId` | |
| POST | `/tools/vips` | `body: { userId }` |
| GET/DELETE | `/tools/vips/:userId` | |
| POST | `/tools/redemptions` | `body: { rewardId, redemptionId, status }` |

## `youtube` (default port 4002) / `tiktok` (default port 4003)

Both expose `GET /health` (which also says whether they are connected) and
`GET /ready`; `youtube` also has `GET /setup`, its setup notes as Markdown.
There is no other management surface; configuration happens entirely through
platform account connection (dashboard) rather than a service REST API.

## `kick` (default port 4009)

⚠️ Built against Kick's published API docs, **not verified against a live
Kick developer account** — see [Connecting Kick](../connect/kick.md). Unlike
`twitch`/`youtube`, this isn't an admin API — it's a webhook receiver plus
health checks; there's no `/rewards`-style management surface today.

| Method | Path | Notes |
|---|---|---|
| GET | `/health`, `/ready` | public |
| POST | `/webhook` | Kick's event delivery endpoint — verifies an RSA-SHA256 signature against Kick's published public key, dedupes via Redis (`kick:webhook:seen:<messageId>`, 24h TTL), normalizes into `StreamEvent`s |

## `integrations` (default port 4004)

| Method | Path | Notes |
|---|---|---|
| GET | `/health`, `/ready` | public |
| GET | `/integrations` | list every loaded integration, built-in or your own, + enabled state, plus each one's `connected` status and (if applicable) a `lastError` string — the same data the Dashboard's Integrations page shows as a connection-error hint |
| PUT | `/integrations/:name/config` | `body: { enabled?, config? }` — merged into the saved config (encrypted fields per its `secretFields`), picked up within about 15 seconds |
| POST | `/integrations/:name/webhook` | one per webhook-driven integration (kofi, patreon, paypal, throne) — public, own check of the sender, not `SERVICE_TOKEN` |
| GET/POST | `/integrations/:name/instances` | `websocket-client`, `http-poll` and `donordrive`: list / add a named instance — see [Integrations](../features/integrations.md) |
| DELETE | `/integrations/:name/instances/:instance` | same three, by instance name |
| GET | `/integrations/homeassistant/entities` | the lights Home Assistant has |
| POST | `/integrations/homeassistant/test` | flashes the lights, `body: { colour? }` |
| GET | `/integrations/midi/devices` | MIDI input ports; 503 where MIDI isn't available |

## `tts` (default port 4005)

| Method | Path | Notes |
|---|---|---|
| GET | `/health`, `/ready` | public |
| GET | `/queue` | current playback queue state |
| DELETE | `/queue/:id` | remove a queued item |
| POST | `/queue/skip` | skip whatever's playing |
| POST | `/queue/ack` | a player reports that it finished an item, `body: { id }` |
| GET/POST | `/sfx` | list / upload SFX files (multipart `file`, `name`; mp3 or wav, at most 20 MB) |
| DELETE | `/sfx/:id` | |
| GET/POST | `/voices` | list / create or replace per-user voice profiles — `body: { platform, userId, username?, engine, voiceId }` |
| DELETE | `/voices/:id` | |
| GET/POST | `/settings` | default engine, chat-TTS gating, cost controls |
| POST | `/settings/credentials/:engine` | `:engine` is one of `elevenlabs`, `azure`, `google` — write-only, never echoed back |
| GET | `/audio/:filename` | public path prefix (`/audio/`) — browser `<audio>` tags fetch this directly |
| GET | `/sfx-files/:filename` | public path prefix (`/sfx-files/`), same reason |

## `ai` (default port 4006)

| Method | Path | Notes |
|---|---|---|
| GET | `/health`, `/ready` | public |
| GET | `/engine/status` | whether a provider is configured/reachable |
| GET | `/personas` | list — creating, changing and deleting happens on the dashboard, not here |
| GET | `/personas/:id` | |
| POST | `/personas/:id/test` | one-off prompt, bypasses normal trigger paths — `body: { message, scopeKey? }`, with a `scopeKey` it uses and adds to that memory |
| GET | `/personas/:id/memory` | list scope buckets |
| GET | `/personas/:id/memory/:scopeKey` | one bucket's history |
| DELETE | `/personas/:id/memory/:scopeKey` / `/personas/:id/memory` | clear one bucket / everything |
| GET | `/captions/status` | whether speech-to-text and translation are configured |
| POST | `/captions/audio` | one spoken piece as `audio/wav`, at most 1 MB |

## `overlays` (default port 4007)

Also on the dashboard's address, which passes `/overlays/...` and `/now-playing/...` on. Whatever comes in
that way or through another proxy needs `OVERLAYS_TOKEN` (`?token=`, a `Bearer` header, or the cookie an
overlay's page sets); the tables below say what needs it in any case. `/now-playing` is the old name of
`/now-playing/track` and only answers on this port.

"token" means the route requires `OVERLAYS_TOKEN`. The rest is open, because
OBS browser sources load it directly, same reasoning as `tts`'s `/audio/`.

| Method | Path | Notes |
|---|---|---|
| GET | `/health`, `/ready` | |
| GET | `/streamtool.js` | the client-side overlay helper script |
| GET | `/emotes.js` | shared 7TV/BTTV/FFZ client-side emote helper, used by `chat-box`/`chat-box-horizontal` |
| GET | `/chat-extras.js`, `/chat-extras.css`, `/games.js`, `/games.css` | shared by the chat boxes and the points-game overlays |
| GET | `/overlays` | list every built-in and user overlay with its `url` and `eventTypes` |
| GET | `/overlays/:name`, `/overlays/:name/:asset` | serves a built-in overlay page/asset |
| GET | `/overlays/user/:name`, `/overlays/user/:name/:asset` | serves a user (custom) overlay from its own volume — see [Overlays](../features/overlays.md) |
| POST | `/overlays/user/:name` | token — create or replace a user overlay, `body: { html }` |
| POST | `/overlays/user/:name/upload` | token — multipart `files`, with an `index.html`; at most 30 files of 10 MB |
| DELETE | `/overlays/user/:name` | token |
| POST | `/overlays/:name/test` | token — push a test event to a named overlay, optional `body: { type, data }` |
| GET | `/overlays/settings` | every overlay's settings, with their schema |
| POST | `/overlays/settings/:overlay` | token — the settings to change |
| GET | `/overlays/assets` | uploaded images, sounds and videos |
| POST | `/overlays/assets` | token — multipart `file`; images and sounds at most 10 MB, videos 50 MB |
| DELETE | `/overlays/assets/:id` | token |
| GET | `/overlays/assets/files/:fileName` | the file itself |
| GET | `/overlays/alerts/variants` | alert types and variants |
| POST | `/overlays/alerts/variants` | token |
| PUT/DELETE | `/overlays/alerts/variants/:id` | token |
| POST | `/overlays/alerts/test-fire` | token — `body: { eventType, variantId?, amount?, unit? }` |
| GET | `/overlays/tip-cup/config` | |
| POST | `/overlays/tip-cup/config` | token |
| GET | `/overlays/tip-cup/total` | |
| GET | `/overlays/tip-cup/aggregate?from=&to=` | income between two ISO dates, optional `types=` and `platforms=` (comma-separated) |
| POST | `/overlays/tip-cup/reset` | token |
| GET | `/overlays/goals/state` | |
| POST | `/overlays/goals/reset` | token — `body: { kind }`: `follow`, `sub`, `bits` or `tip` |
| GET | `/overlays/supporters` | `?scope=all-time` or this stream, optional `?kinds=` |
| GET | `/overlays/subathon/state` | |
| POST | `/overlays/subathon/control` | token — `body: { command, duration? }`: `start`, `pause`, `resume`, `add` or `stop` |
| GET | `/overlays/countdown` | the countdown of the stream screens |
| POST | `/overlays/countdown` | token — `body: { duration }`, like `10m`, at most 24h; empty clears it |
| GET | `/overlays/clips/pool?orientation=<horizontal\|vertical>` | merged Twitch + local-upload clip pool; only uploads for `vertical` |
| GET | `/overlays/clips/uploads` | list locally-uploaded clips |
| POST | `/overlays/clips/uploads` | token — multipart upload (`file`, `name`, `orientation`); mp4, webm or mov, at most 200 MB |
| DELETE | `/overlays/clips/uploads/:id` | token |
| GET | `/overlays/clips/files/:filename` | static-serves an uploaded clip's video file |
| GET | `/overlays/credits/snapshot` | all-time points + this session's top chatters/recent supporters |
| POST | `/overlays/credits/config` | token — section sizes / scroll speed |
| GET | `/overlays/shoutout/current` | the card on screen |
| POST | `/overlays/shoutout/queue` | token — `body: { login }` |
| POST | `/overlays/shoutout/done` | token — the overlay reports a card done, `body: { id }` |
| GET/POST | `/overlays/shoutout/friends` | token — automatic shoutouts; `body: { platform, userId }` |
| DELETE | `/overlays/shoutout/friends/:id` | token |
| GET | `/overlays/shoutout/people?q=` | token — find someone to add |
| GET | `/overlays/pokeball/state` | the six places |
| POST | `/overlays/pokeball/active` | token — `body: { slot, pokemonId?, ball? }`: `slot` is 1 to 6, `pokemonId: null` empties the ball, at least one of the two is needed |
| POST | `/overlays/pokeball/clear` | token — empties all six places, the kinds of ball stay |
| GET/POST | `/overlays/pokeball/sets` | token — saved parties; `body: { name }` saves the current one, over a set with the same name |
| POST | `/overlays/pokeball/sets/:id/load` | token — puts a saved set on screen |
| DELETE | `/overlays/pokeball/sets/:id` | token |
| GET | `/overlays/pokeball/species` | |
| GET | `/overlays/pokeball/sprite/:id`, `/overlays/pokeball/ball/:id` | PNG pictures |
| GET | `/overlays/counter/value?id=<n>` | one counter, 404 if it doesn't exist |
| GET | `/overlays/queue/state` | current game queue + max size — see [Game Queue](../features/game-queue.md) |
| GET | `/overlays/bingo/board` | current bingo board snapshot, 404 if none active |
| GET | `/overlays/raffle/state` | current open raffle snapshot, 404 if none open |
| GET | `/overlays/poll/state` | current open poll snapshot, 404 if none open |
| GET | `/overlays/ad-break/state` | `{ ad }`, `null` if none is running |
| GET | `/overlays/games/:overlay/state` | the round of a points-game overlay |
| GET | `/overlays/games/image/:roundId` | the picture of a guessing round |
| GET | `/overlays/games/image/test` | the picture the dashboard's test button uses; `?phase=playing` gives its shadow |
| GET | `/overlays/game-effects/state` | |
| GET | `/overlays/catch/state`, `/overlays/drop/state`, `/overlays/avatars/state` | screen games |
| GET | `/overlays/lurkers/state` | |
| GET | `/overlays/viewer-podium/state` | `?month=previous`, `?basis=hours` |
| GET | `/overlays/avatar/twitch/:id` | redirects to a Twitch profile picture |
| GET | `/overlays/highlight/snapshot`, `/overlays/chat/badges`, `/overlays/pixel-canvas/snapshot` | token — what these overlays load when they connect |
| GET | `/overlays/pronouns/:login` | token — `null` unless pronouns are switched on |
| POST | `/overlays/screen-toys/started` | token — the overlay reports a toy started, `body: { id }` |
| GET | `/overlays/tts-player/current` | token |
| POST | `/overlays/tts-player/ack` | token — `body: { id }` |
| GET | `/overlays/tts-player/media/:kind/:filename` | token |
| GET | `/now-playing/track`, `/now-playing`, `/now-playing/cover?id=` | the current song and its cover |
| POST | `/now-playing/track`, `/now-playing` | `OVERLAYS_TOKEN` or the player token from the Now Playing page — `body: { title, artist?, album?, cover_url?, duration?, progress? }`, or `{ playing: false }` |
| GET | `/now-playing/listenbrainz/1/validate-token` | for players that can send to a ListenBrainz server |
| POST | `/now-playing/listenbrainz/1/submit-listens` | player token — only `playing_now` is used |

Mods connect to this service at `/overlays/game-link`, see
`docs/develop/game-mod-protocol.md`. For the overlay feed see
[WebSocket API](websocket-api.md).

## `public-api` (default port 4008)

The one deliberately internet-facing service — see
[Installation: Kubernetes](../install/kubernetes.md). Auth here is a viewer
session cookie (issued after Twitch OAuth login; with
`TWITCH_EXTENSION_SECRET` set also a Twitch Extension's token as
`Authorization: Bearer`), not `SERVICE_TOKEN` —
this service talks to `core` using `SERVICE_TOKEN` as a *client*, it
doesn't require it from its own callers.

| Method | Path | Notes |
|---|---|---|
| GET | `/health`, `/ready` | public |
| GET | `/auth/twitch/login` | starts viewer OAuth (separate, identity-only Twitch app — see `TWITCH_VIEWER_*` in [Environment Variables](../install/environment-variables.md)); `?redirect=` is where the viewer returns to, on one of `PUBLIC_API_ORIGINS`; 503 if that app isn't configured |
| GET | `/auth/twitch/callback` | |
| POST | `/auth/logout` | |
| GET | `/me` | current viewer session |
| GET | `/me/points` | viewer's own loyalty balance |
| GET | `/me/history` | viewer's own ledger history, `?limit=` (default 25, at most 100) |
| GET | `/leaderboard?limit=` | from `core`'s `/loyalty/leaderboard` (at most 100) — `{platform, id, username, balance}[]`; `id` is a stable public id, not the platform's user id |
| GET | `/store` | proxies `core`'s `/store`, without `linkedActionId` |
| POST | `/store/:itemId/redeem` | on behalf of the logged-in viewer |
| GET | `/songqueue` | `{id, query, status, createdAt, requestedBy}[]` |
| POST | `/songqueue` | on behalf of the logged-in viewer — `body: { query }`, a YouTube link |
| GET | `/commands`, `/chat-commands` | the commands viewers can use, from `core`'s `/commands/public` — `{command, actionName, description, cooldownMs, cooldownScope, userLevel, platforms}[]`. Left out: disabled commands, commands for moderators or the broadcaster, commands of games that are off, and any whose level is not certain (an OR, a variable, a regex). This is *not* the redemption store (`/store`) — commands and store items are separate concepts, don't conflate them in a client |
| GET | `/effects` | the game effects menu with prices |
| GET | `/effects/menu` | the same as a ready-made page |
| POST | `/effects/:effectId/request` | on behalf of the logged-in viewer — `body: { requestKey, choice? }`; `requestKey` is new for every click (8 to 64 letters, numbers or `-`), so a repeated request doesn't pay twice |
| GET | `/guest/:token`, `/guest/callback`, `/guest/manage/:token` | pages for an invited guest streamer |
| POST | `/guest/manage/:token/stop` | the guest stops sharing |

Note: `GET /me` returns **401 JSON** (`{error: "Not signed in."}`), not a
200 with a null body, when there's no viewer session — check the status
code, not just try to parse the body. `GET /leaderboard`, `/store`,
`/songqueue`, and `/commands` are cached (`PUBLIC_API_CACHE_TTL_MS`,
default 20s), `/effects` for at most 5s; `/me`, `/me/points`, `/me/history` are never cached. All
routes except `/health` and `/ready` are rate-limited (`PUBLIC_API_RATE_LIMIT_MAX` per
`PUBLIC_API_RATE_LIMIT_WINDOW_MS`, default 60 req/60s per IP; a 429 carries
a `retry-after` header) since this is the one surface reachable by an
anonymous internet client. Cross-origin credentialed requests (a separate
site calling this with `fetch(..., {credentials: 'include'})`) only work if
that site's exact origin is listed in `PUBLIC_API_ORIGINS` — see
[Environment Variables](../install/environment-variables.md). See
[Example: Public API Website](examples/viewer-website.md) for a full
worked client.
