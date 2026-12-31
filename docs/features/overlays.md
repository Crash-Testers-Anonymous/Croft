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
| `chat-box` | `/overlays/chat-box` | chat.message, chat.command, and message.delete, ban, timeout, chat.clear to take moderated messages off screen |
| `chat-box-horizontal` | `/overlays/chat-box-horizontal` | same feed as `chat-box`, horizontal ticker-style layout instead of a vertical list, as a separate overlay to switch between rather than a toggle |
| `first-time-chatter` | `/overlays/first-time-chatter` | chat.message, chat.command (only reacts when `data.isFirstTimeChatter` is true) |
| `media-request` | `/overlays/media-request` | none via events — driven entirely by `overlay.trigger` action-step commands |
| `heart-rate` | `/overlays/heart-rate` | heartrate.update (the [Croft Heart app](integrations.md#heart-rate-without-pulsoid), or Pulsoid) |
| `sub-train` | `/overlays/sub-train` | hypetrain.begin/progress/end/cooldown, subscribe, subscribe.gift |
| `emote-wall` | `/overlays/emote-wall` | chat.message |
| `tip-cup` | `/overlays/tip-cup` | cheer, subscribe, subscribe.gift, superchat, gift, donation |
| `counter` | `/overlays/counter?id=<counter id>` | none via events — driven entirely by `overlay.trigger` action-step commands, same as `media-request` |
| `clips` | `/overlays/clips` | none via events — fetches its own clip pool via REST on load |
| `credits` | `/overlays/credits` | none via events — fetches its own snapshot via REST on load |
| `game-effects` | `/overlays/game-effects` | none via events — pushed by core's game effects engine: what is on with the time left, who asked, what is next. Settings on the Overlays page: side, scale, queue, totals, sound |
| `queue` | `/overlays/queue` | none via events — driven entirely by `overlay.trigger` action-step commands, same as `counter`/`media-request` — see [Game Queue](game-queue.md) |
| `bingo` | `/overlays/bingo` | none via events — driven entirely by `overlay.trigger` (`bingo.new`/`.mark`/`.win`) |
| `raffle` | `/overlays/raffle` | none via events — driven entirely by `overlay.trigger` (`raffle.open`/`.update`/`.winner`/`.close`/`.cancel`) |
| `poll` | `/overlays/poll` | none via events — driven entirely by `overlay.trigger` (`poll.open`/`.update`/`.close`/`.cancel`) |
| `tts-player` | `/overlays/tts-player` | none via events — the sound of the TTS/SFX/media queue and the words being spoken, see [TTS and SFX](tts-and-sfx.md) |
| `pokeball` | `/overlays/pokeball` | none via events — set on the dashboard's Pokeball page, see below |
| `airport` | `/overlays/airport` | none via events — a departures board for a viewer who says they are leaving, pushed by the `departure.show` step (`!airport`) |
| `wheel` | `/overlays/wheel` | none via events — prize wheel (points game) |
| `boss` | `/overlays/boss` | none via events — boss fight (points game) |
| `heist` | `/overlays/heist` | none via events — heist (points game) |
| `slots` | `/overlays/slots` | none via events — slot machine (points game) |
| `fishing` | `/overlays/fishing` | none via events — fishing (points game) |
| `word-game` | `/overlays/word-game` | none via events — five-letter word game (points game) |
| `trivia` | `/overlays/trivia` | none via events — trivia question (points game) |
| `guess-emote` | `/overlays/guess-emote` | none via events — guess the emote (points game) |
| `whos-that-pokemon` | `/overlays/whos-that-pokemon` | none via events — guess the Pokemon from its shadow (points game) |
| `catch` | `/overlays/catch` | none via events — catching game (`!catch`) |
| `drop` | `/overlays/drop` | none via events — parachute drop and plinko (`!drop`, `!plinko`) |
| `avatars` | `/overlays/avatars` | none via events — a small character for everyone who chats |
| `emote-fx` | `/overlays/emote-fx` | chat.message, chat.command — emote combo counter; confetti, fireworks, hearts and `!kappagen` come from the `fx.start`/`fx.kappagen` steps |
| `shoutout` | `/overlays/shoutout` | none via events — one shoutout card at a time: picture, last game, clip |
| `ad-break` | `/overlays/ad-break` | ad.warning, ad.begin, ad.end — Twitch ad countdown |
| `subathon` | `/overlays/subathon` | none via events — the subathon clock |
| `goals` | `/overlays/goals` | none via events — follower, sub, bits and tip bars |
| `event-list` | `/overlays/event-list` | none via events — recent follows and support, as a list or a ticker |
| `labels` | `/overlays/labels?label=<label>` | none via events — one name, such as the latest follower or top tipper |
| `screens` | `/overlays/screens?screen=<starting\|brb\|ending>` | chat.message, message.delete, ban, timeout, chat.clear, moderation.flag — starting soon, BRB and ending screens |
| `stamp-card` | `/overlays/stamp-card` | none via events — daily check-in (`!checkin`) |
| `lurkers` | `/overlays/lurkers` | none via events — who is lurking (`!lurk`) |
| `viewer-podium` | `/overlays/viewer-podium` | none via events — top three viewers of the month |
| `walk-on` | `/overlays/walk-on` | none via events — greeting for a chosen viewer's first message of the stream |
| `highlight` | `/overlays/highlight` | message.delete, ban, timeout, chat.clear (these take a message down) — one chat message or question shown large (`!highlight`, Q&A) |
| `screen-toys` | `/overlays/screen-toys` | none via events — short effects from the `toy.play` step |
| `pixel-canvas` | `/overlays/pixel-canvas` | none via events — a canvas chat paints on (`!pixel`) |
| `captions` | `/overlays/captions` | ban, timeout, message.delete, chat.clear (these remove a viewer's translation) — live captions and chat translations |
| `now-playing` | `/overlays/now-playing` | none via events — the current song |
| `custom` | `/overlays/custom` | everything (`*`) — a commented example to copy from |

`alert-box` specifically can be muted on the fly with the mod-only
`!alerts off` chat command, without disconnecting the browser source or
touching OBS — see [Built-in Chat Commands](chat-commands.md). Every
other overlay above keeps receiving events normally while alerts are muted.

`counter` needs a query param — `?id=<counter id>` — since a stream can
have several named counters (deaths, wins, ...) all sharing this one
template; create counters and get their ids from the dashboard's Counters
page (`/counters`), or `GET /counters` on `core`. See
[Action Steps Reference](action-steps.md) for the
`counter.increment`/`decrement`/`reset`/`get` action steps that drive it,
including the optional "track separately per game" scoping tied to
Twitch's category (renamed from "reset per game" — it doesn't delete
anything, it tracks a separate running total per category and resumes the
old total when you switch back).

`first-time-chatter` tracks "first time this stream session" — not
all-time — across all connected platforms, so the same person chatting
from Twitch then YouTube in one session still only pops once per
platform. The seen-chatter set lives in Redis and clears automatically when
a new broadcast starts (a second platform going live, or a connector
restarting mid-stream, does not clear it). Supports `?duration=`,
`?bg=`, and `?text=` query params for customization, same pattern as
`alert-box`.

If `OVERLAYS_TOKEN` is set, append `?token=<OVERLAYS_TOKEN>` to the URL
(`&token=` after another parameter). The URLs on the dashboard's Overlays
page already have it. In production the service does not start without a
token.

## Settings

These overlays have settings on the dashboard's Overlays page. A change
reaches open overlays at once. A URL parameter with the name of the setting
overrides it for one Browser Source, for example `?theme=neon` or
`?sound=0`:

| Overlay | Settings |
|---|---|
| `alert-box` | `duration`, `volume`, `filter`, `bg`, `bgOpacity`, `text` |
| `chat-box`, `chat-box-horizontal` | `theme` (`classic`, `neon`, `bubble`, `terminal`, `minimal`), `pronouns`, `badges` |
| `wheel`, `boss`, `heist`, `slots`, `fishing`, `word-game`, `trivia`, `guess-emote`, `whos-that-pokemon` | `sound`, `volume`, `showSeconds` |
| `game-effects` | `side`, `scale`, `queue`, `totals`, `sound` |
| `emote-fx` | `combo`, `comboThreshold`, `comboSeconds`, `count`, `size`, `seconds`, `channel`, `twitchUserId` |
| `shoutout` | `raiders`, `clips`, `seconds`, `cardSeconds` |
| `subathon` | `title`, `showWhenIdle`, `initialMinutes`, `maxHours`, `secondsSub`, `secondsSubTier2`, `secondsSubTier3`, `secondsGiftSub`, `secondsPer100Bits`, `secondsPerTip`, `secondsPerSuperchat`, `secondsPer100Coins` |
| `goals` | `<kind>On`, `<kind>Label`, `<kind>Target`, `<kind>Start` for `follow`, `sub`, `bits` and `tip`; `jokeMode`, `jokeCloseAt`, `jokeStep`, `show` |
| `event-list` | `layout` (`list`, `ticker`), `maxItems`, `showFollows`, `showSubs`, `showBits`, `showTips`, `showRaids` |
| `labels` | `label` (`latest-follower`, `latest-sub`, `latest-gifter`, `latest-cheer`, `latest-tip`, `latest-raid`, `top-tipper`, `top-cheerer`, `top-gifter`), `title`, `scope` (`stream`, `all-time`) |
| `screens` | `screen`, `startingTitle`, `brbTitle`, `endingTitle`, `showBackground`, `showChat`, `showEvents`, `socialLinks`, `rotateSeconds` |
| `catch` | `x`, `scale`, `sound` |
| `drop` | `scale`, `best`, `sound` |
| `avatars` | `scale`, `names` |
| `ad-break` | `title`, `subtitle`, `showWarning`, `chime` |
| `airport` | `title`, `subtitle`, `destinations`, `seconds` |
| `stamp-card` | `cardSize`, `seconds`, `position`, `sound` |
| `lurkers` | `title`, `max`, `position` |
| `viewer-podium` | `title`, `month` (`current`, `previous`), `basis` (`points`, `hours`) |
| `walk-on` | `seconds`, `volume`, `jingle` |
| `highlight` | `questionsOpen`, `colour`, `position` |
| `screen-toys` | `sound`, `volume` |
| `pixel-canvas` | `open`, `width`, `height`, `coordinates` |
| `tts-player` | `showText`, `position` |
| `pokeball` | `rows`, `direction` |
| `captions` | `fontSize`, `colour`, `translationColour`, `position`, `seconds`, `lines`, `background`, `showOriginal`, `showChat` |
| `now-playing` | `accent`, `position`, `showCover`, `showAlbum`, `tunaUrl` |
| `custom` | `title`, `seconds`, `colour`, `position`, `debug`, `ignore`, `sound` |

A URL parameter only changes what that page shows. Rules the server applies,
such as `raiders`, `questionsOpen`, `open`, the subathon times and the goal
targets, are read from the dashboard setting.

Alert texts, sounds, pictures and amount tiers are on the Alerts page. The
tip cup and the credits roll have their own forms on the Overlays page. The
rules of the games are on each game's own page.

These parameters exist on the URL only: `emote-wall` takes `density`, `size`
(pixels) and `style` (`float-up`, `explode`, `rain`); `heart-rate` takes
`danger` (bpm, default 160); `drop` takes `channel` and `twitchUserId`;
`avatars` takes `max`.

## `chat-box` / `chat-box-horizontal` — badges + third-party emotes

Both chat overlays show a small platform badge per message
(twitch/youtube/tiktok/kick) and render 7TV, BTTV, and FFZ emotes inline — all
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

Two more parameters work on both:

- `?platforms=twitch,youtube` — show only these platforms (default all)
- `?fade=<seconds>` — how long a message stays (default 25; `0` never fades)

With `pronouns` on, the `overlays` service looks up each Twitch chatter at
`pronouns.alejo.io` (`PRONOUNS_API_URL` points it elsewhere). `badges` shows
the badges you hand out on the Chat Badges page.

`chat-box-horizontal` is a genuinely separate overlay, not a query-param
toggle on `chat-box` — add whichever one (or both) as its own Browser
Source depending on whether you want a vertical list or a horizontal
ticker-style strip.

## `pokeball`

A party of six places, each with its own ball and a Pokemon or none (a closed
ball). Set them on the dashboard's Pokeball page: pick a place, then its ball
and its Pokemon (search by name or number; **Recall** closes the ball). There
are 38 balls from the games, plus the "Stream Ball" drawn by Croft, which is
the default. The overlay lines the six up as big as fits the browser source: wide
for a row, tall for a stack. To choose yourself, per scene and without touching
the dashboard, add this to the browser source's URL:

| URL | Looks like |
|---|---|
| `?rows=1` | one row of six |
| `?rows=2` | two rows of three |
| `?rows=1&direction=vertical` | one column of six |
| `?rows=2&direction=vertical` | two columns of three |

The URL already has a `?token=`, so write `&rows=2`. The party itself is saved
and survives a restart.

Under **Saved sets** on the same page you keep a party per game: type a name and
save, **Load** puts all six places (balls included) back, and **Delete** removes
the set. Saving under a name that exists replaces that set. **Clear party**
empties all six places at once, for a new randomizer run; saved sets stay.

- `GET /overlays/pokeball/state` — the party
- `POST /overlays/pokeball/active` (requires token) — change one place:
  `{ slot, pokemonId?, ball? }`. `slot` is 1 to 6, `pokemonId: null` recalls,
  and at least one of `pokemonId` and `ball` is needed
- `POST /overlays/pokeball/clear` (requires token) — empty all six places; the
  kinds of ball stay
- `GET`/`POST /overlays/pokeball/sets` (requires token) — the saved sets;
  `POST { name }` saves the current party, over a set with the same name
- `POST /overlays/pokeball/sets/:id/load`, `DELETE /overlays/pokeball/sets/:id`
  (require token)
- `GET /overlays/pokeball/species` — the names to pick from

Names come from [PokeAPI](https://pokeapi.co) and sprites from
[PokeAPI/sprites](https://github.com/PokeAPI/sprites), fetched by `overlays` at
run time (it needs internet egress) and cached in the database; none are stored
in this repository. Pokemon
and its artwork belong to Nintendo / Game Freak / The Pokemon Company. To use
another source, set `POKEAPI_URL` and `POKEMON_SPRITE_BASE_URL`
(`<base>/<id>.png`) on `overlays`. Ball pictures come from the same base with a
final `pokemon` replaced by `items`. The catching game and "Who's that Pokemon"
also read `POKEAPI_URL` on `core`.

## `tts-player` — see [TTS and SFX](tts-and-sfx.md)

The audio sink for the TTS/SFX/media queue. Draws nothing.

## `tip-cup`

A running-total overlay with its own state, separate from the generic
event stream:

- `GET /overlays/tip-cup/config` / `POST /overlays/tip-cup/config` — get/set
  config (requires the overlays token to write)
- `GET /overlays/tip-cup/total` — current total
- `POST /overlays/tip-cup/reset` — reset to zero (requires token)
- `GET /overlays/tip-cup/aggregate?from=<ISO date>&to=<ISO date>` — total over
  a period, from the event log; optional `types` and `platforms`, comma
  separated

The reset period is `session`, `daily`, `monthly` or `all-time`. `session`
starts over when the `overlays` service restarts, not when a stream starts.

## `clips` — BRB filler

Plays a random clip, then advances to another when it ends — good for a
BRB scene. A Twitch clip gets 60 seconds, because its player does not report
the end. `?maxSeconds=<n>` sets that time and also cuts off longer uploads.
Draws from two merged sources:

- Up to 20 of your own Twitch clips, fetched live via Helix on every load (nothing's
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

## `queue` — see [Game Queue](game-queue.md)

- `GET /overlays/queue/state` — the current queue + max size, the overlay's
  own initial-load snapshot
- Live updates arrive via `overlay.trigger` pushes, after a change in chat or
  on the dashboard's Queue page

## `bingo` / `raffle` / `poll`

Three single-instance overlays — one active bingo board, one open raffle, one
open poll at a time (no query param to select between multiple; unlike
`counter`, there's nothing to disambiguate). Each has a REST snapshot for the
overlay's own initial load, with live updates pushed after that via
`overlay.trigger` when an action step changes something — see [Action Steps
Reference](action-steps.md) for exact params on the
`game.bingo_*`/`raffle.*`/`poll.*` action steps that drive them, and the
dashboard's **Bingo**/**Raffles**/**Polls** pages for authoring a phrase pool
and starting/closing a raffle or poll.

A raffle or poll that you start, close or cancel on the dashboard page updates
an open overlay and is announced in chat, like the action steps do. One with a
duration closes by itself.

- `GET /overlays/bingo/board` — `{ squares: Array<{text, marked} | null> }`,
  25 entries, index 12 (dead-center) is always `null` (the free square).
  404 `{error: 'No active bingo board.'}` if no board has been drawn yet.
- `GET /overlays/raffle/state` — `{ id, name, status, winnerCount,
  entryCost, endsAt, entryCount }`. 404 if no raffle is currently open.
- `GET /overlays/poll/state` — `{ id, question, options, status, endsAt,
  votes }` (`votes` parallels `options` by index). 404 if no poll is
  currently open.

Viewers enter an open raffle with `!enter` and vote in an open poll with
`!vote <n>`. Mods can also start, close and cancel both from chat — see
[Built-in Chat Commands](chat-commands.md).

## User (custom) overlays

Drop your own overlay into the `packages/overlays/user` volume (mounted at
`./packages/overlays/user` in `docker-compose.yml`) — either a single
`<name>.html` file, or a folder `<name>/` with an `index.html` plus its own
assets. You can also paste HTML or upload the files (up to 30, 10MB each)
under **New custom overlay** on the Overlays page. It's served at
`/overlays/user/<name>` and gets the `custom` filter (every event type). No
restart needed — `overlays` discovers new files via
`packages/overlays/src/discovery.ts`.

## `streamtool.js`

Every overlay page includes `/streamtool.js`, a small client-side helper
that opens the overlay's WebSocket connection and exposes an event-emitter
style API:

```js
streamtool.on('follow', (event) => { /* event.source.displayName, etc. */ });
streamtool.on('*', (event) => { /* everything this overlay's filter allows */ });
streamtool.settings((s) => { /* dashboard settings, on load and after every change */ });
```

See [WebSocket API](../develop/websocket-api.md) for the raw message shapes underneath
this helper, if you're building outside `streamtool.js` (e.g. a
non-browser overlay client).

## Firing overlay events from an action

The `overlay.trigger` action step (see
[Action Steps Reference](action-steps.md)) pushes a synthetic event
to a named overlay's WS clients regardless of that overlay's normal event
filter — this is how `media-request` and manual test-fires work, and how
you'd wire a custom trigger-driven animation on a `custom` overlay.

`alert-box` also takes control events this way: `alert.pause`,
`alert.resume`, `alert.stop` (dismiss the one showing), `alert.clear` (drop the
queue), `alert.remove` (`data.id`), and `alert.block_user` /
`alert.unblock_user` (`data.userId`).
