# Game Queue

A **viewer** queue — "who's up next to play with the streamer" / a co-op
sign-up list. Separate from the song-request queue (`!songrequest`, see
[Built-in Chat Commands](Built-in-Chat-Commands)) — don't confuse the two.

Backed by `game_queue_entries` (one row per queued viewer, unique on
`(platform, userId)` so nobody can double-join) and a singleton
`game_queue_config` row (`maxSize`, default 20). Position is derived from
`joinedAt` order — FIFO, no separate position column to keep in sync.

**Persistent by default** — a viewer's spot survives a restart/reconnect
and does **not** auto-clear when a new stream session starts. Clear it
yourself (Dashboard's Game Queue page or `!queue clear`) when you want a fresh
start.

## Chat commands

```
!join                 join the queue (everyone)
!position              check your own spot (everyone)
!queue                 same as !position — shows your own status, not "join"
!queue list            list everyone currently queued, in order (everyone)
!queue next            mod-only — pops the next person, announces who's up
!queue remove <user>   mod-only — removes a specific viewer (by user name)
!queue clear           mod-only — wipes the whole queue
!queue max <n>         mod-only — sets the queue size cap
```

`!queue`'s seeded trigger has **no** `userLevel` clause at the trigger
level (unlike `!command`/`!automod`, whose whole trigger is mod-gated) —
`queue.manage`'s own `execute()` checks `event.data.userLevel` inline
before allowing `next`/`remove`/`clear`/`max`, since bare `!queue` and
`!queue list` need to work for everyone. A non-mod attempting a mod-only
sub-command gets "Only mods can do that." in chat.

## Dashboard

The **Game Queue** page (`/queue`) mirrors every mod action above — live list,
pop-next button, remove-by-name, clear, and a form to set the max size —
plus an at-a-glance current queue view.

## Overlay

`/overlays/queue` — an "up next" browser source. Pull-only on load (`GET
/overlays/queue/state`, initial snapshot) then live-updated via
`overlay.trigger` pushes (`{overlay: 'queue', type: 'queue.update', data:
{entries: [...]}}`) fired by every `queue.join`/`queue.manage` mutation —
same pattern as the [raffle/poll overlays](Overlays#bingo--raffle--poll).
Changes made on the dashboard page are not pushed: they show with the next
chat change, or when you refresh the browser source. The
person in position 1 is visually highlighted as "up next."

## Action steps

| Step | Backs |
|---|---|
| `queue.join` | `!join` — checks max size, checks not-already-queued, joins, replies with position |
| `queue.position` | `!position` — replies with the caller's own position or "not in the queue" |
| `queue.manage` | `!queue [sub-command]` — bare/`list` for everyone, `next`/`remove`/`clear`/`max` mod-only |

See [Action Steps Reference](Action-Steps-Reference) for the full step
catalog.
