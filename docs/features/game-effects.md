# Game effects

Viewers pay to change the game while you play. This page is the design. How to set it up is in
[SETUP.md](../install/setup-guide.md#31-game-effects), the protocol for mods is in
[GAME-MOD-PROTOCOL.md](../develop/game-mod-protocol.md).

## Parts

```
chat / channel points / bits / tips / subs / viewer menu (public-api)
        │
        ▼
core: catalogue ─► request queue (Postgres) ─► one operation at a time over Redis
        │                                              │
        │                         ┌────────────────────┴───────────────┐
        ▼                         ▼                                    ▼
overlay "game-effects"   integrations: game console          overlays: /overlays/game-link
                         (Minecraft RCON, generic RCON)       (mods, key press helper)
```

- **Pack**: the effect list of one game, in code (`packages/shared/src/game-packs/`). Adding a pack
  copies its effects into the database, where price, cooldown, length and limits are yours to change.
- **Connector**: how a game is reached: `minecraft`, `rcon`, `mod` or `keys`. A new game needs a pack
  and one of these, nothing in the engine.

## States

`requested → paid → queued → running → done`, or `→ failed → refunded`. The first three happen in one
database transaction and are kept as times on the request; the others are its status.

- **Paid once.** Points are taken in the same database transaction that creates the request, and every
  request has a unique payment reference: the platform's own id (chat message, notification,
  redemption, transaction). A message that is delivered or read again cannot pay or run twice. An
  event older than 5 minutes runs nothing; if it was paid and never handled, it is given back.
- **Not lost.** An event that fails on the database is kept in Valkey and tried again.
- **Given back once.** The refund changes `failed` to `refunded` and credits the points in one
  transaction. Channel points go back through
  Twitch, which only cancels a redemption that is not fulfilled yet; so a timed effect is fulfilled when
  its time is up. Bits, tips and subs cannot be given back by us:
  the viewer gets loyalty points instead and chat says so.
- **An operation runs at most once.** Before a connector touches the game it claims the operation id in
  Redis. When core gives up waiting it claims the same id, so a late connector finds it taken.
- **Undo is stored before the effect starts.** A timed effect has its undo in the database before the
  first command is sent. After a restart the loop continues from there; an undo is repeated until the
  game confirms it.
- **An undo can wait.** When the player is away or the chunk is not loaded, the undo is repeated until it
  works. Meanwhile only the same kind of effect waits, not the queue.
- **No confirmation means failed.** Each command has a pattern for the reply that proves it worked.
  Anything else is undone and given back.

## Safety

- Commands are templates that belong to the effect. Values are typed (`choice`, `int`, `player`) and
  checked when requested and again when the command is built. Viewer names and messages are never part
  of a command. A player name must match the game's own rule (Minecraft: 3 to 16 of `A-Z a-z 0-9 _`).
- Per effect: price, cooldown, length, limit per viewer per stream, minimum level.
- Pause stops new requests, holds the queue, and undoes what is running; effects that are cut short are
  given back. Dashboard button and mod command `!pausefx`.
- Nothing starts while the stream is offline, unless you switch that on. Requests that wait too long are
  given back.
- Banned and timed-out viewers cannot request until that is lifted (Twitch tells us when the
  `channel:moderate` permission is there, otherwise use the dashboard); what they had waiting is given back. A name that trips an
  Auto-Moderation word rule is shown as "A viewer".
- Keys: only a fixed list of single keys, off by default, only while the window you named is in front.
- Online games with anti-cheat are not supported and get no pack.

## Guest streamers

In a Twitch Shared Chat a message counts once, in the chat it was written in. Answers in a guest's chat
are limited and use a connection of their own. A guest's events are kept for 15 minutes at most and are
deleted with the guest.

A guest's events never enter the normal event stream. They carry `channel` and go to a stream of their
own that only game effects reads, and every normal reader drops an event with a guest channel. So
alerts, points, goals, counters and AI cannot react to a guest's chat.

- Invite link: 32 random bytes, stored as a hash, single use, expires, and only for the Twitch account
  it was made for.
- Scopes: `channel:read:subscriptions` and `channel:read:redemptions`. Bits come from public chat.
- Tokens are encrypted. The guest gets a page to stop sharing at any time.
- When the session ends (stream offline, you end it, or the guest stops), the sign-in is revoked at
  Twitch and the guest's data is deleted, unless you saved them as a regular. Points that viewers were
  given back stay with those viewers.

## What each platform can pay with

| | Twitch | YouTube | TikTok | Kick |
|---|---|---|---|---|
| Loyalty points with `!effect` | yes | yes | yes | yes |
| Channel points | yes | no | no | no |
| Bits / Super Chat / gifts | bits | Super Chat | gifts | no |
| New sub, gift subs | yes | yes | no | yes |
| Minimum level | yes | yes | no | no |

Tips from Ko-fi, StreamElements, PayPal, DonorDrive and TITS work with every platform. A new Patreon
pledge counts as a new sub. The viewer menu knows
Twitch sign-ins only. Croft cannot answer in TikTok chat.
