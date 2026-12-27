# Overlays

Browser-source overlays served by the `overlays` service
(`packages/overlays`) — add each as an OBS/Streamlabs browser source
pointed at the URL shown below.

## Built-in overlays

Each has a fixed, server-side event-type filter (so a chatty overlay like
`chat-box` doesn't waste bandwidth on clients that only care about alerts):

| Overlay | URL | Events forwarded |
|---|---|---|
| `alert-box` | `/overlays/alert-box` | follow, subscribe, subscribe.gift, subscribe.milestone, cheer, superchat, gift, donation, raid, host |
| `chat-box` | `/overlays/chat-box` | chat.message, chat.command |
| `chat-box-horizontal` | `/overlays/chat-box-horizontal` | chat.message, chat.command — same feed as `chat-box`, horizontal ticker-style layout instead of a vertical list, as a separate overlay to switch between rather than a toggle |
| `first-time-chatter` | `/overlays/first-time-chatter` | chat.message, chat.command (only reacts when `data.isFirstTimeChatter` is true) |
| `media-request` | `/overlays/media-request` | none via events — driven entirely by `overlay.trigger` action-step commands |
| `heart-rate` | `/overlays/heart-rate` | heartrate.update (Pulsoid integration) |
| `sub-train` | `/overlays/sub-train` | hypetrain.begin/progress/end/cooldown, subscribe, subscribe.gift |
| `emote-wall` | `/overlays/emote-wall` | chat.message |
| `tip-cup` | `/overlays/tip-cup` | cheer, subscribe, subscribe.gift, superchat, gift, donation |
| `counter` | `/overlays/counter?id=<counter id>` | none via events — driven entirely by `overlay.trigger` action-step commands, same as `media-request` |
| `clips` | `/overlays/clips` | none via events — fetches its own clip pool via REST on load |
| `credits` | `/overlays/credits` | none via events — fetches its own snapshot via REST on load |
| `game-effects` | `/overlays/game-effects` | none via events — pushed by core's game effects engine: what is on with the time left, who asked, what is next. Settings on the Overlays page: side, scale, queue, totals, sound |
| `queue` | `/overlays/queue` | none via events — driven entirely by `overlay.trigger` action-step commands, same as `counter`/`media-request` — see [Game Queue](Game-Queue) |
| `bingo` | `/overlays/bingo` | none via events — driven entirely by `overlay.trigger` (`game.bingo_new`/`game.bingo_mark`) |
| `raffle` | `/overlays/raffle` | none via events — driven entirely by `overlay.trigger` (`raffle.create`/`.enter`/`.close`/`.cancel`) |
| `poll` | `/overlays/poll` | none via events — driven entirely by `overlay.trigger` (`poll.create`/`.vote`/`.close`/`.cancel`) |
| `custom` | `/overlays/custom` | everything (`*`) |

`alert-box` specifically can be muted on the fly with the mod-only
`!alerts off` chat command, without disconnecting the browser source or
touching OBS — see [Built-in Chat Commands](Built-in-Chat-Commands). Every
other overlay above keeps receiving events normally while alerts are muted.

`counter` needs a query param — `?id=<counter id>` — since a stream can
have several named counters (deaths, wins, ...) all sharing this one
template; create counters and get their ids from the dashboard's Counters
page (`/counters`), or `GET /counters` on `core`. See
[Action Steps Reference](Action-Steps-Reference) for the
`counter.increment`/`decrement`/`reset`/`get` action steps that drive it,
including the optional "track separately per game" scoping tied to
Twitch's category (renamed from "reset per game" — it doesn't delete
anything, it tracks a separate running total per category and resumes the
old total when you switch back).

`first-time-chatter` tracks "first time this stream session" — not
all-time — across all connected platforms, so the same person chatting
from Twitch then YouTube in one session still only pops once per
platform. The seen-chatter set lives in Redis and clears automatically
whenever any platform reports `stream.online`. Supports `?duration=`,
`?bg=`, and `?text=` query params for customization, same pattern as
`alert-box`.

If `OVERLAYS_TOKEN` is set, append `?token=<OVERLAYS_TOKEN>` to the URL.

## `chat-box` / `chat-box-horizontal` — badges + third-party emotes

Both chat overlays show a small platform badge per message
(twitch/youtube/tiktok) and render 7TV, BTTV, and FFZ emotes inline — all
three services. Emote lookups run entirely client-side (`/emotes.js`,
shared by both overlays, same "served via an explicit route, not a
generic static passthrough" convention as `streamtool.js`) — all three
APIs allow cross-origin browser requests, no API key required. A slow or
unreachable emote service just means that service's emotes don't render;
message text and the other services' emotes are unaffected.

Pass both of these on the Browser Source URL so channel-specific emote
sets resolve (each service keys off a different identifier):

- `?channel=<twitchLogin>` — powers FFZ (login-keyed)
- `?twitchUserId=<numeric id>` — powers 7TV + BTTV (numeric-ID-keyed)

Missing either just skips that service's channel-specific set (BTTV's
global emotes and everything else still work).

`chat-box-horizontal` is a genuinely separate overlay, not a query-param
toggle on `chat-box` — add whichever one (or both) as its own Browser
Source depending on whether you want a vertical list or a horizontal
ticker-style strip.

## `pokeball`

A capture ball that releases the active Pokemon. Pick it on the dashboard's
Pokeball page (search by name or number; **Recall** closes the ball). The
choice is saved and survives a restart.

Names come from [PokeAPI](https://pokeapi.co) and sprites from
[PokeAPI/sprites](https://github.com/PokeAPI/sprites), fetched by `overlays` at
run time (it needs internet egress); none are stored in this repository. Pokemon
and its artwork belong to Nintendo / Game Freak / The Pokemon Company. To use
another source, set `POKEAPI_URL` and `POKEMON_SPRITE_BASE_URL`
(`<base>/<id>.png`) on `overlays`.

## `tts-player` — see [TTS and SFX](TTS-and-SFX)

The audio sink for the TTS/SFX/media queue. Draws nothing.

## `tip-cup`

A running-total overlay with its own state, separate from the generic
event stream:

- `GET /overlays/tip-cup/config` / `POST /overlays/tip-cup/config` — get/set
  config (requires the overlays token to write)
- `GET /overlays/tip-cup/total` — current total
- `POST /overlays/tip-cup/reset` — reset to zero (requires token)

## `clips` — BRB filler

Plays a random clip, then advances to another when it ends — good for a
BRB scene. Draws from two merged sources:

- Your own Twitch clips, fetched live via Helix on every load (nothing's
  stored locally for these — `twitch`'s `GET /clips` is the source of
  truth). Twitch-only; there's no equivalent public clips API on
  YouTube/TikTok.
- Locally-uploaded clip files (`.mp4`/`.webm`/`.mov`, up to 200MB), managed
  from the Dashboard's Clips page.

Handles both landscape and vertical/Shorts-style source video without
needing separate overlay builds — playback always letterboxes/pillarboxes
(`object-fit: contain`, centered), never crops or stretches, regardless of
the clip's own aspect ratio. If you run both a landscape and a vertical
scene, tag each upload's orientation on the Clips page and point each
scene's Browser Source at the matching filtered URL:

- `/overlays/clips?orientation=horizontal` — landscape uploads + all
  Twitch clips (Twitch clips are always landscape, so they're only ever
  included here, never in a vertical-filtered request)
- `/overlays/clips?orientation=vertical` — vertical-tagged uploads only
- `/overlays/clips` — everything, regardless of orientation

REST endpoints (all under the `overlays` service):

- `GET /overlays/clips/pool?orientation=<horizontal|vertical>` — the merged
  pool the overlay itself fetches on load
- `GET /overlays/clips/uploads` — list local uploads
- `POST /overlays/clips/uploads` (multipart, requires token) — upload a
  clip (`file`, `name`, `orientation`)
- `DELETE /overlays/clips/uploads/:id` (requires token) — remove an upload

## `credits` — end-credits roll

A scrolling roll modeled on
[SogeBot's own credits overlay](https://github.com/sogebot/sogeBot/blob/master/src/overlays/credits.ts),
with three sections:

1. **All-time points leaderboard** — top N by loyalty-point balance, across
   all connected platforms. Works regardless of whether chat/event logging
   is enabled, since it reads the loyalty-points table directly.
2. **Top chatters this stream** — by message count, scoped to the most
   recently-started stream session.
3. **Recent supporters this stream** — subs, gifted subs, cheers,
   superchats, gifts, donations, raids, and follows since that session
   started.

Sections 2 and 3 need chat/event logging enabled (Settings page) — without
it, they render as empty rather than erroring.

Configurable from the Overlays page's **End credits roll** section (how
many entries each section shows, scroll speed), or per-Browser-Source with
`?speed=<px/sec>` to override just the scroll speed for one scene without
touching the shared setting.

REST endpoints:

- `GET /overlays/credits/snapshot` — the full snapshot the overlay itself
  fetches on load (config + all three sections)
- `POST /overlays/credits/config` (requires token) — update section sizes /
  scroll speed

## `queue` — see [Game Queue](Game-Queue)

- `GET /overlays/queue/state` — the current queue + max size, the overlay's
  own initial-load snapshot
- Live updates arrive via `overlay.trigger` pushes from `queue.join`/
  `queue.manage` — no polling needed

## `bingo` / `raffle` / `poll`

Three single-instance overlays — one active bingo board, one open raffle,
one open poll at a time (no query param to select between multiple; unlike
`counter`, there's nothing to disambiguate). Each has a REST snapshot for
the overlay's own initial load, with live updates pushed after that via
`overlay.trigger` — see [Action Steps Reference](Action-Steps-Reference)
for exact params on the `game.bingo_*`/`raffle.*`/`poll.*` action steps
that drive them, and the dashboard's **Bingo**/**Raffles**/**Polls** pages
for authoring a phrase pool and starting/closing a raffle or poll.

- `GET /overlays/bingo/board` — `{ squares: Array<{text, marked} | null> }`,
  25 entries, index 12 (dead-center) is always `null` (the free square).
  404 `{error: 'No active bingo board.'}` if no board has been drawn yet.
- `GET /overlays/raffle/state` — `{ id, name, status, winnerCount,
  entryCost, endsAt, entryCount }`. 404 if no raffle is currently open.
- `GET /overlays/poll/state` — `{ id, question, options, status, endsAt,
  votes }` (`votes` parallels `options` by index). 404 if no poll is
  currently open.

Chat entry into an open raffle/poll uses whatever alias the streamer's
configured on the Settings page (default `!enter` for raffles, `!vote <n>`
for polls) — see [Built-in Chat Commands](Built-in-Chat-Commands).
Starting/closing a raffle or poll itself is a Dashboard action (the
Raffles/Polls pages), not a chat command.

## User (custom) overlays

Drop your own overlay into the `packages/overlays/user` volume (mounted at
`./packages/overlays/user` in `docker-compose.yml`) — either a single
`<name>.html` file, or a folder `<name>/` with an `index.html` plus its own
assets. It's served at `/overlays/user/<name>` and gets the `custom`
filter (every event type). No restart needed — `overlays` discovers new
files via `packages/overlays/src/discovery.ts`.

## `streamtool.js`

Every overlay page includes `/streamtool.js`, a small client-side helper
that opens the overlay's WebSocket connection and exposes an event-emitter
style API:

```js
streamtool.on('follow', (event) => { /* event.source.displayName, etc. */ });
streamtool.on('*', (event) => { /* everything this overlay's filter allows */ });
```

See [WebSocket API](WebSocket-API) for the raw message shapes underneath
this helper, if you're building outside `streamtool.js` (e.g. a
non-browser overlay client).

## Firing overlay events from an action

The `overlay.trigger` action step (see
[Action Steps Reference](Action-Steps-Reference)) pushes a synthetic event
to a named overlay's WS clients regardless of that overlay's normal event
filter — this is how `media-request` and manual test-fires work, and how
you'd wire a custom trigger-driven animation on a `custom` overlay.
