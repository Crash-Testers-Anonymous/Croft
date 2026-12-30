# Rewards and Loyalty

The points/loyalty system, redemption store, and song requests — all one
underlying balance system, exposed through several front doors.

## Points

Every viewer has a per-platform loyalty balance (`loyaltyPoints` table,
unique on `platform` + `userId`). Balances change via:

- `points.add` / `points.subtract` action steps (see
  [Action Steps Reference](action-steps.md)) — for example on a sub or
  a cheer. A subtraction stops at 0
- Watch time (below), chat games, points games, screen games and check-in
  bonuses
- `!give`, which moves points between two viewers on the same platform
- Redemption store purchases (below), which subtract cost automatically
- `core`'s REST API — `POST /loyalty/:platform/:userId/adjust` for direct
  admin adjustment
- `public-api`'s viewer-facing endpoints (see
  [REST API Reference](../develop/rest-api.md))

Every change except watch time is recorded in a separate audit-trail table
(`loyaltyLedger`, with a reason such as `adjust`, `redeem`, `songrequest`,
`gift-sent` or `checkin`) — `loyaltyPoints.balance` stays a fast running
total, the ledger is what backs the viewer-facing history endpoint. The name
shown for points in chat ("points" by default) is set on the Settings page.

### Watch-time accrual

Currently-active viewers earn points once a minute automatically, no
action step needed — the accrual rate is configurable **per platform**
(Settings page, for Twitch, YouTube and TikTok), defaulting to 1 point/minute
for any platform not explicitly set; Kick always uses the default. `0` switches
accrual off for a platform. Who counts as active:

- **Twitch**: everyone in the chatter list, read once a minute while live. The
  account has to be a moderator and have the `moderator:read:chatters` scope.
- **TikTok**: from joining until 5 minutes without any activity, because TikTok
  never says that a viewer left.
- **YouTube and Kick**: neither has a viewer list, so a viewer counts while
  live from a chat message until 5 minutes without a new one.

## Redemption store

Configured on the dashboard's **Rewards Store** page (`/rewards`). Each store
item (`redemptionStoreItems`) has:

- `cost` — points required
- `fulfillmentType`: `manual` (a mod fulfills it by hand — shows up in a
  pending queue) or `action_trigger` (redeeming it automatically fires a
  linked action, e.g. "500 points → play an SFX")
- `linkedActionId` — only used by `action_trigger` items

A viewer redeems via the `points.redeem` action step, the `!redeem [item]`
chat command (`redeem.command` — see
[Built-in Chat Commands](chat-commands.md)), or `public-api`'s
`POST /store/:itemId/redeem`. Every redemption is logged in
`redemptionLog` with a `pending`/`fulfilled`/`rejected` status. Rejecting one
that is pending gives the points back, once.

## Song requests

Two front doors onto the same request list (`addSongRequest`/
`listSongQueue` in `core`'s repo layer):

- **`!songrequest <YouTube URL>`** chat command (`song.request` action
  step) — always free (cost `0`), no cooldown of its own beyond whatever
  cooldown you set on the trigger itself.
- **`core`'s `/songqueue` REST endpoints** (consumed by `public-api` for a
  viewer-facing, non-chat front end) — it has to be a YouTube link. It costs
  `SONG_REQUEST_COST` points (`0` by default) and is rate-limited by
  `SONG_REQUEST_COOLDOWN_MS`, using the same cooldown-acquire mechanism as
  triggers.

A request plays through the same `media.play` command as the action step
(`tts` service, fetches via `yt-dlp`) — see
[Action Steps Reference](action-steps.md) for why that step also
fires an overlay trigger alongside the audio queue. Mods can skip whatever's
playing with `!skipsong` (`song.skip` → `queue.skip`), once you have added that
command — see [Built-in Chat Commands](chat-commands.md). A request leaves
the list once it has played. One that is skipped before it starts, can't be
fetched or is still waiting when `tts` restarts is marked `rejected`: points
paid for it go back, once, and the viewer is told in chat. A song that is
skipped while it plays keeps its price.

## Channel points (Twitch)

Twitch channel-point redemptions arrive as `redeem` `StreamEvent`s from the
`twitch` connector. A trigger picks one by its title (`rewardTitle`) — see
[Actions and Triggers](actions-and-triggers.md). This is separate from the
redemption store above (Twitch's own reward catalog)
versus Croft's own cross-platform points store (works the same across
Twitch, YouTube, TikTok and Kick viewers; balances are kept per platform).

Under **Twitch channel points** on the **Rewards Store** page you make rewards on
Twitch, with a cost and a cooldown. A new one is hidden from viewers until you
switch it on. Set the cooldown there and not only on the trigger: Twitch then
greys the reward out, while a trigger's cooldown lets viewers pay for nothing.
Croft can only change rewards it made itself. A reward does nothing until an
action listens for its title.
