# Rewards and Loyalty

The points/loyalty system, redemption store, and song requests — all one
underlying balance system, exposed through several front doors.

## Points

Every viewer has a per-platform loyalty balance (`loyaltyPoints` table,
unique on `platform` + `userId`). Balances change via:

- `points.add` / `points.subtract` action steps (see
  [Action Steps Reference](Action-Steps-Reference)) — typically wired to
  watchtime ticks, chat activity, or manual triggers
- Redemption store purchases (below), which subtract cost automatically
- `core`'s REST API — `POST /loyalty/:platform/:userId/adjust` for direct
  admin adjustment
- `public-api`'s viewer-facing endpoints (see
  [REST API Reference](REST-API-Reference))

Every change is recorded in a separate audit-trail table (`loyaltyLedger`,
one row per `points.add`/`points.subtract`/`redeem`/`songrequest`) —
`loyaltyPoints.balance` stays a fast running total, the ledger is what
backs the viewer-facing history endpoint.

### Watch-time accrual

Currently-active viewers earn points once a minute automatically, no
action step needed — the accrual rate is configurable **per platform**
(Settings page), defaulting to 1 point/minute for any platform not
explicitly set. Twitch and TikTok have reliable per-viewer presence data
(`viewer.join`/`viewer.leave`); **YouTube does not** — there's no public
API for per-viewer presence, so YouTube's rate has no effect unless/until
a connector starts reporting real viewer activity for it. Not a bug,
a real limitation of YouTube's public API surface.

## Redemption store

Configured on the dashboard's **Rewards** page (`/rewards`). Each store
item (`redemptionStoreItems`) has:

- `cost` — points required
- `fulfillmentType`: `manual` (a mod fulfills it by hand — shows up in a
  pending queue) or `action_trigger` (redeeming it automatically fires a
  linked action, e.g. "500 points → play an SFX")
- `linkedActionId` — only used by `action_trigger` items

A viewer redeems via the `points.redeem` action step, the `!redeem [item]`
chat command (`redeem.command` — see
[Built-in Chat Commands](Built-in-Chat-Commands)), or `public-api`'s
`POST /store/:itemId/redeem`. Every redemption is logged in
`redemptionLog` with a `pending`/`fulfilled`/`rejected` status.

## Song requests

Two front doors onto the same underlying queue (`addSongRequest`/
`listSongQueue` in `core`'s repo layer):

- **`!songrequest <YouTube URL>`** chat command (`song.request` action
  step) — always free (cost `0`), no cooldown of its own beyond whatever
  cooldown you set on the trigger itself.
- **`core`'s `/songqueue` REST endpoints** (consumed by `public-api` for a
  viewer-facing, non-chat front end) — a request here costs
  `SONG_REQUEST_COST` points (`0` by default) and is rate-limited by
  `SONG_REQUEST_COOLDOWN_MS`, using the same cooldown-acquire mechanism as
  triggers.

Either way, playback goes through the `media.play` action step (`tts`
service, fetches via `yt-dlp`) — see
[Action Steps Reference](Action-Steps-Reference) for why that step also
fires an overlay trigger alongside the audio queue. Mods can skip whatever's
playing with `!skipsong` (`song.skip` → `queue.skip`).

## Channel points (Twitch)

Twitch channel-point redemptions arrive as `redeem` `StreamEvent`s from the
`twitch` connector and can be tied to a trigger via `channelPointCost` on
the trigger row — see [Actions and Triggers](Actions-and-Triggers). This is
separate from the redemption store above (Twitch's own reward catalog,
managed via `twitch`'s `/rewards` REST endpoints — see
[REST API Reference](REST-API-Reference)) versus streamtool's own
cross-platform points store (works the same across Twitch, YouTube, and
TikTok viewers).
