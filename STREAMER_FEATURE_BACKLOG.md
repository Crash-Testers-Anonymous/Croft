# Feature backlog — handoff doc, updated 2026-08-07

This file is the up-to-date remaining-work list plus everything a fresh
agent needs to pick up where this session left off, without re-deriving
context by re-reading the whole codebase. Read this whole file before
starting.

**Repo**: `git.example.com/zoe/streamerbots` (Forgejo, private). Working copy
lives at `/Users/zoe/Documents/code/streamingbot` (main checkout) — recent
sessions have worked in a git worktree at
`/Users/zoe/Documents/code/streamingbot/.claude/worktrees/project-agent-breakdown-71db3e`
on branch `claude/project-agent-breakdown-71db3e`, but **new branches should
use a `feature/...` prefix, not `claude/...`** (explicit user preference).
Docker Compose stack (`postgres`, `redis`, `core`, `twitch`, `youtube`,
`tiktok`, `integrations`, `tts`, `ai`, `overlays`, `public-api`, `dashboard`)
runs locally via `docker compose up -d` from the repo root — **run builds
from whichever worktree/branch you're actually working on**, since
`docker compose build` uses whatever's on disk in its build context; a
build run from the wrong directory silently picks up the wrong branch's
code (this bit a session earlier — verify with `git branch --show-current`
in the same shell before building).

All of Tier 1 and Tier 2 is done as of this update (see the "Done this
cycle" list at the bottom for what shipped and where — worth skimming for
established patterns before building something new, since several items
below reuse them). What's left is Tier 3 — design-blocked, needs a
conversation first, not a dev-time gap.

**Also shipped 2026-08-07, session 2 — D5 (clips overlay) + D6 (end-credits
overlay)**: both built and merged in one PR after a brainstorming pass that
unblocked their open design questions (see the Tier 3 list below — both
are now removed from it). Branch `feature/clips-and-credits-overlays`.

- **D5 — clips overlay** (`/overlays/clips`): BRB filler merging Twitch's
  own live-fetched clips (`packages/twitch/src/api.ts`'s `getTopClips`, new
  `GET /clips` on the twitch service) with locally-uploaded files (new
  `clip_uploads` table, `packages/overlays/src/clips.ts`, multipart upload
  via the Dashboard's new `/clips` page). Handles both landscape and
  vertical/Shorts source video via one overlay build — `object-fit:
  contain` + centering (never crop/stretch) plus a `?orientation=
  horizontal|vertical` query param that filters the pool server-side (see
  `clips-snapshot.ts`'s `getClipPool`) so a streamer running separate
  landscape/vertical OBS scenes points each at the matching pool. Twitch
  clips are always excluded from a vertical-filtered request (they have no
  orientation of their own, always landscape) rather than shown squashed.
- **D6 — end-credits overlay** (`/overlays/credits`): SogeBot-parity
  scrolling roll (reference:
  github.com/sogebot/sogeBot/blob/master/src/overlays/credits.ts) — an
  all-time points leaderboard (works regardless of logging settings, reads
  `loyalty_points` directly) plus a per-session recap (top chatters by
  message count, recent subs/gifts/cheers/superchats/donations/raids/
  follows since the most-recently-started `stream_sessions` row) that DOES
  need chat/event logging enabled to have anything to show. No new
  tracking table needed — computed live at snapshot time from
  `loyalty_points`/`chat_messages`/`events`/`stream_sessions`, all of which
  already existed; only a small `credits_config` singleton row was added
  for section sizes/scroll speed. New `packages/overlays/src/credits.ts`,
  config UI on the Overlays dashboard page (matches the existing tip-cup
  config section's placement/pattern).
- Both overlays are pull-only (no `overlay.trigger` push mechanism) —
  they fetch their own state via REST on `streamtool.ready` and need no
  server-side "fire this" step, unlike bingo/raffle/counter.
- Helm chart updated to match: new `clips` PVC (`persistence.clips.size`,
  default `5Gi` — sized above sfx/overlayUser since clip video runs much
  larger) mounted on the `overlays` Deployment alongside the pre-existing
  `overlay-user` one, plus a `TWITCH_URL` env var so `overlays` can reach
  `twitch`'s new `/clips` endpoint in-cluster.
- Verification: biome ✅, tsc (root workspaces + dashboard's own) ✅, 497/497
  vitest tests across all 55 files ✅ (13 new: `clips.test.ts`,
  `clips-snapshot.test.ts`, `credits.test.ts`), `helm lint`/`helm template`
  ✅. Live-verified end-to-end against the real running stack: real Twitch
  clips fetched via Helix, a real clip upload/list/orientation-filter/
  delete/serve round-trip, real credits snapshot against live TikTok
  loyalty-points/chat/gift data, credits config persisted via REST.
- **One real bug found and fixed during verification, worth remembering**:
  a Docker named volume's *first-ever* mountpoint takes on whatever
  ownership the image's `RUN mkdir` step left it with at build time — but
  only if that happens BEFORE the volume has any content. Forgot this
  initially (added `ensureClipsDir()` as a runtime `mkdir` call only, same
  as `discovery.ts`'s user-overlays dir), which left the volume
  root-owned and every write from the unprivileged `streamtool` container
  user failing with EACCES. Fixed by adding a `RUN mkdir -p ... && chown
  -R streamtool:nodejs ...` step to `packages/overlays/Dockerfile`,
  matching `packages/tts/Dockerfile`'s existing sfx/audio dir handling —
  but since the bad volume had already been created once locally, also had
  to manually re-chown the existing volume's contents
  (`docker run --rm -v streamtool_clips-data:/data alpine chown -R 1001:1001 /data`)
  to actually fix the already-running local stack; a fresh install
  wouldn't need that extra step since it'd never have created the
  wrong-permission volume in the first place.
- Docs updated: `docs/SETUP.md` new §12, Forgejo wiki's `Overlays.md` /
  `REST-API-Reference.md` / `Environment-Variables.md` /
  `Helm-Values-Reference.md`.

**Also shipped 2026-08-07, session 3 — D3 (auto-moderation)**: full detail
in the Tier 3 D3 entry below (now crossed off) — rule engine
(`automod_rules` table, `automod.check`/`automod.manage` action steps,
new `/automod` dashboard page, `!automod` chat command) plus surfacing
the AI-assisted moderation toggle that already existed but had no
dashboard UI. Docs: `docs/SETUP.md` new §13, Forgejo wiki's new
`Auto-Moderation.md` page (linked from `Built-in-Chat-Commands.md` and
`AI-Personas.md`).

**Also shipped 2026-08-07, session 4 — D4 (game queue), D7 (timers page),
D8 (chat overlay redesign)**: full detail in each item's own Tier 3 entry
below (all three now crossed off). Built in parallel via three git
worktrees + subagents (`.worktrees/d7-timers`, `.worktrees/d4-queue`,
`.worktrees/d8-chat-redesign`, on branches `feature/d7-timers-page`/
`feature/d4-game-queue`/`feature/d8-chat-overlay-redesign`), each isolated
to avoid collisions, then merged serially into `main` (all three merged
clean — the only shared touched file across branches, `packages/overlays/
src/registry.ts`, auto-merged with zero conflicts since D4 and D8 added
entries at different points in the same file). Verification (biome/
typecheck/tests, 539/539 passing across 57 files, up from 518/56) and
Docker rebuild+live-verification happened AFTER merging, against the
actual merged result, not per-branch — this caught one real integration
bug (`/emotes.js`'s missing route, see D8's own note) that no single
subagent's isolated verification could have caught, since the bug was
about a shared static-file-serving convention neither branch owned in
isolation. Worth remembering for future parallel-subagent batches: always
re-verify (build, test, and — critically — live-deploy-and-poke) the
MERGED result, not just each branch independently.

**Also shipped 2026-08-07, session 1** — YouTube connector multi-broadcast support
(BookStack spec: Specs book, page id 530). Branch `feature/youtube-multi-broadcast`,
commit `b9c1b18`. Summary: `YoutubeChatPoller` now manages a
`Map<broadcastId, ManagedBroadcast>` polling each active YouTube live stream
independently. Chat replies target the specific broadcast's `liveChatId` from
the triggering event. `mod.ban`/`mod.timeout` fan out to all active streams.
`stream.update_info` appends `" [Shorts]"` to the title of the manually
designated Shorts broadcast (picker stored as `youtubeShortsBroadcastId` in the
`dashboard-settings` config row). `sendChatMessage` in core now accepts
`contextEvent: StreamEvent` (was `contextPlatform: Platform`) so `liveChatId`
and `broadcastId` thread through to outbound `chat.send` payloads for YouTube.
Dashboard settings page has a new YouTube Multi-Broadcast & Shorts picker section.
Verification: biome ✅, tsc ✅, youtube 9/9 unit tests ✅, core 28/28 ✅,
Docker containers healthy ✅. Needs merge to main and `docker compose pull && up -d`
once merged.

---

## Tier 1 remaining

**None.** The one item still listed in earlier versions of this doc
("Ollama endpoint → OpenAI-compatible") turned out to already be done —
verified live: `packages/ai/src/engines/index.ts` already supports
`AI_PROVIDER=openai` + `AI_BASE_URL` pointed at any OpenAI-compatible
endpoint (a separate `openai-compatible.ts` engine already exists
alongside `ollama.ts`), and it's already documented in `docs/SETUP.md`
§8. Don't rebuild this — if `AI_PROVIDER=openai` doesn't work as
expected, that's a bug in the existing implementation, not a missing
feature.

## Tier 2 remaining

Numbers match the task-tracker IDs (same numbering shown in-session via
the TaskList tool) so a reference to "#28" means the same thing in both
places.

- **#27** ✅ **More integrations** — done, 4 of 5.
  - **DonorDrive** (Extra Life, etc.) — real public REST API, poll-only
    (no webhook), unauthenticated (public campaign data). New module
    `packages/integrations/src/integrations/donordrive.ts` polls a
    participant's donation feed, tracks last-seen donation ID in Redis.
  - **Crowd Control** — real public PubSub WebSocket
    (`wss://pubsub.crowdcontrol.live/`), explicitly documented as
    third-party-tool-usable, unauthenticated for the read-only "report an
    effect was triggered" use case this needs. New module
    `packages/integrations/src/integrations/crowdcontrol.ts`.
  - **TreatStream** — 🔲 **correction, 2026-08-07**: previously marked not
    feasible — that was wrong, and the error is worth understanding so it
    doesn't repeat. The original check looked up `treatstream.io`, which
    genuinely doesn't resolve — but the real service is at
    `treatstream.com` (`.com`, not `.io`), which is live and has a real,
    documented API: OAuth2 code-flow auth
    (`POST https://treatstream.com/Oauth2/Authorize/token`, 30-day access
    tokens, 180-day refresh tokens), a REST poll endpoint
    (`GET /api/getMonthTreats/{access_token}`, last 30 days of received
    treats), and — the interesting part — a real-time push channel: trade
    the access token for a `socket_token` via
    `POST https://treatstream.com/Oauth2/Authorize/socketToken`, then open
    a Socket.IO connection to `https://nodeapi.treatstream.com/` (query
    param `token=<socket_token>`) and listen for a `realTimeTreat` event.
    Docs are live at `https://treatstream.com/api/details`. Not yet built —
    this is now a real, buildable integration, not a dead one. Closest
    existing template is `donordrive.ts` (poll-based, tracks last-seen ID)
    for the REST half, though the Socket.IO push means this could skip
    polling entirely and work more like `crowdcontrol.ts`'s WebSocket
    module instead — worth building against the real Socket.IO channel
    rather than falling back to polling, since it's actually available
    here. Needs a real TreatStream account to get OAuth client
    credentials and verify the wire shape before shipping, same
    unverified-until-tested caveat as `tits.ts`/`voicemod.ts` below.
  - **T.I.T.S.** — ⚠️ built, but best-effort/unverified. Local-websocket
    integration (same category as `obs.ts`/`vtubestudio.ts`), but
    T.I.T.S.'s API is community-documented, not officially published, and
    there was no running instance to confirm the wire protocol against.
    New module `packages/integrations/src/integrations/tits.ts` — flagged
    clearly in its own doc comment: default port `24051`, whether an auth
    handshake is required, and the exact donation-event JSON shape all
    need verification against a real instance before this is
    production-solid.
  - **Voicemod** — ⚠️ built, wire-protocol details need verification.
    Command-dispatch only (no inbound events, same shape as
    `obs.command`/`vtubestudio.command`) — Voicemod does have a real,
    officially-documented local WebSocket API (unlike T.I.T.S., not just
    community-inferred), but exact action/method names
    (`registerClient`/`loadVoice`/`toggleVoiceChanger`/`playMeme`) and the
    response envelope weren't captured from a live instance. New module
    `packages/integrations/src/integrations/voicemod.ts`.

  This was built by parallelizing 5 subagents, each in its own `git
  worktree` (`.worktrees/<name>`, now gitignored) to avoid collisions on
  shared files (`packages/shared/src/types.ts`'s Platform/EventType
  unions, `packages/integrations/src/integrations/index.ts`'s MODULES
  array, `packages/dashboard/lib/integrations-schema.ts`) — each subagent
  built only its own new file(s) and reported back the exact snippets
  needed for the shared files, which got applied serially afterward, one
  cherry-pick + merge at a time, to avoid multi-agent edit conflicts.
  Worth reusing this pattern for the next batch of similarly-independent,
  self-contained work.
- **#28** ✅ **Discord: use bot token to actually respond in Discord**, plus
  channel selection per purpose — done.
  `discord.send` (`packages/integrations/src/integrations/discord.ts`) now
  accepts an explicit `channelId` or a `purpose` (resolved against a new
  `config.channels: {purpose, channelId}[]` mapping) — either routes
  through the bot's own discord.js client (`client.channels.fetch(...).send(...)`)
  instead of the webhook path, which is required for the bot to actually
  reply/react as itself (a webhook is a separate, decoupled identity).
  Resolution precedence: `channelId` > `purpose` > `webhook` (original,
  unchanged behavior) — an existing action using only `webhook` still
  works. Also added a new core action step, `discord.reply`
  (`packages/core/src/plugins/builtin/chat.ts`), which needs zero params:
  it pulls `channelId` straight off the triggering event's `data`
  (already captured by the bot connection on every inbound
  `chat.message`/`chat.command`) and dispatches `discord.send` under the
  hood — this is "reply where the command came from," distinct from
  purpose-based one-way sends like a clips/live-notifications post.
  No-ops on a non-Discord trigger so it can sit in a shared action
  without a per-platform conditionTree branch. Dashboard's Discord
  integration card got a matching `channels` JSON field alongside the
  existing `webhooks` field.
- **#30** ✅ **Local dashboard users with permission levels** — done.
  Design spec: https://git.example.com/books/specs-CdD/page/spec-2026-08-06-dashboard-users-with-permission-levels.
  Five roles (`owner`/`editor`/`mod`/`viewer`/`noaccess`, in `users.role`
  — plain `varchar`, matching this codebase's existing enum-as-varchar
  convention, not a real Postgres enum). Exactly one `owner` is enforced
  at the DB level via a partial unique index
  (`users_single_owner_idx ON users ((role = 'owner')) WHERE role = 'owner'`),
  not just app logic — confirmed live: a raw `INSERT ... role='owner'`
  against an install that already has one gets rejected with a real
  Postgres constraint violation. The old single-owner invariant (every
  login path linking onto the one existing account) is gone — a second
  identity via ANY method (local/Twitch/YouTube/Keycloak) now creates its
  own new account, defaulting to `noaccess` until an owner promotes them
  on the new `/users` page. Twitch/YouTube each have a per-provider
  "allow new accounts via this login" toggle on that page (default on);
  Keycloak deliberately has no such toggle since it's a trusted
  self-hosted IdP the admin already gates separately. New
  `packages/dashboard/lib/authz.ts` (`requireRole`/`requireExactRoles`)
  is the enforcement layer every one of the 14 pre-existing
  `*-actions.ts` files now calls as the first line of every mutating
  function — before this, ZERO server actions checked anything beyond
  "is there a session at all" (confirmed by grepping for
  `requireUserId()` callers before starting: there were none). Page-level
  redirects in Server Components are a UX nicety on top, not the real
  gate, since Next.js Server Actions are directly POST-invocable
  regardless of what UI renders them.
- **#31** ✅ **Standard chat games — duel, votekick, bingo** — done.
  Design spec: https://git.example.com/books/specs-CdD/page/spec-2026-08-06-standard-chat-games-duel-votekick-bingo.
  `!duel <user> <amount>` — challenger sets the wager, target has 60s to
  `!accept`/`!decline` (Redis `SET NX`-backed pending state, one per
  target, `packages/core/src/game-state.ts`), 50/50 coin flip on accept,
  winner takes both stakes via `repo.transferLoyaltyPoints` — same
  no-house-edge model as `game.roulette`. `!votekick <user>` — everyone
  can start/vote (vote count is the gate, not a permission level),
  dashboard-configurable threshold/window/timeout (Settings page —
  defaults 5 votes/60s/600s), passing dispatches a real `mod.timeout`.
  Can't votekick the connected streamer (no persisted per-viewer
  moderator list exists in this schema to check the TARGET's level
  against, so that's the one DB-backed protection actually available).
  Bingo — `!bingonew`/`!bingo <n>` (mod-only), shared 5x5 board with a
  free center square, phrases drawn from a streamer-authored pool (new
  `/bingo` dashboard page), win = any completed row/column/diagonal,
  fires `overlay.trigger`. New DB tables `bingo_phrases`/`bingo_board`
  (singleton). All 6 new commands seeded as starter commands
  (`packages/db/drizzle/0023_seed_chat_games.sql`). Live-verified
  end-to-end against the real running stack: real balance transfer on
  a duel win, real `mod.timeout` OutboundCommand on a passed votekick,
  real bingo win detection + `overlay.trigger` dispatch.
- **#32** ✅ **First-time-chatter overlay** — done. When someone chats for
  the first time this stream session (across Twitch/YouTube/TikTok, all
  feeding one overlay), fires a banner with their name on screen.
  "First time" = first message this stream session, not first-time-ever;
  resets on `stream.online` from any platform.
  **Important architecture correction vs. the original plan below**:
  don't compute this in `packages/core`'s `onInboundEvent` — that pipeline
  only affects what `core` itself sees. `overlays`/`ai`/`tts` each read
  the raw Redis stream independently via their own consumer group, so
  anything that needs to be visible to overlays must be stamped in
  `publishEvent` (`packages/shared/src/redis-bus.ts`), the one choke
  point every connector (twitch/youtube/tiktok — three separate
  processes) calls before XADD. Tracking state also has to live in Redis
  (not an in-process `Set`), since the three connectors are separate
  processes. Implementation: `packages/shared/src/first-time-chatters.ts`
  (`markChatterSeen`/`resetFirstTimeChatters`, Redis `SADD`/`DEL` against
  key `streamtool:seen-chatters`, member `${platform}:${userId}` so
  identical user IDs across platforms don't collide) — `publishEvent`
  stamps `data.isFirstTimeChatter` on `chat.message`/`chat.command`;
  `core`'s `onInboundEvent` just calls `resetFirstTimeChatters` on
  `stream.online`. New overlay at
  `packages/overlays/public/overlays/first-time-chatter/`, modeled on
  `alert-box` (`?duration=`/`?bg=`/`?text=` query params). Verify via raw
  `redis-cli XADD` does NOT work for this — it bypasses `publishEvent`
  entirely, so the flag never gets stamped; you have to actually invoke
  `publishEvent()` from inside a connector container (or via real
  platform traffic) to get a true test.

## Tier 3 — needs a design pass or explicit input before code makes sense

**Correction, 2026-08-07**: the line below ("none of these have changed...
still all blocked") was WRONG and stayed wrong for a while — a separate
opencode session on 2026-08-06 (titled "Principal Engineer Review of
Streaming Platform," session id `ses_028107c45ffecStBFQ2qTdygfv`, recovered
from opencode's local SQLite session store since it was never exported to
BookStack or back to this file) actually ran a full Q&A pass on every
D1–D8 item and got real answers for all of them except D2. Those answers
just never made it into this file or into a BookStack spec before that
session ended — so a fresh read of this doc looked like nothing had been
decided, when in fact D3/D4/D7/D8's answers below have been sitting
unused since 2026-08-06. D1/D5/D6 have since been built (see above) —
D2/D3/D4/D7/D8 are still open, but **already scoped, not still needing a
conversation** — go straight to writing a BookStack spec (or building
directly, for D7 which needs no new backend) instead of re-running the
Q&A.

- ~~**D1** Cross-stream raffle overlay + cross-stream poll overlay~~ — ✅
  **done** (already shipped, this doc just never got updated to reflect
  it — commit `80e4122 feat(raffles,polls): add cross-stream raffle + poll
  overlays with dashboard UI`, same feature as item **#31**'s raffle/poll
  half in the Tier 2 "Done this cycle" list above). All four open
  questions resolved: entry syntax is `!enter`/`!vote <n>` (both
  dashboard-configurable aliases, see Settings' Raffle & Poll Aliases
  section), weighting is a per-raffle/poll sub-multiplier applied to
  entrants with subscriber/broadcaster userLevel, duration is
  dashboard-configurable (fixed countdown via `durationSeconds`, or manual
  `raffle.close`/`poll.close`), and past results live on their own
  dedicated `/raffle-poll-history` dashboard page. If picking this up
  again for any reason, don't re-scope it — check the existing
  implementation first (`packages/core/src/plugins/builtin/raffles.ts`,
  `packages/overlays/src/raffles.ts`, `packages/overlays/public/overlays/
  {raffle,poll}/`) since it's a real, live, full-stack feature already.
- **D2** 🔲 **Contests** — undefined. Could mean a structured
  competition-with-voting, something raffle/poll-like but longer-running,
  clip contests, or something else — needs the actual definition before it
  can even be scoped. Confirmed still parked as of the 2026-08-06 Q&A
  session (session title "Principal Engineer Review of Streaming
  Platform") — user explicitly said they'd forgotten their own original
  intent for this one, so it stays undefined; not blocking anything else.
- ~~**D3** Auto-moderation~~ — ✅ **done** as of 2026-08-07. Built exactly
  to the 2026-08-06 Q&A scope below, no re-scoping needed:
  - Rule engine: one table (`automod_rules`) covers all three rule types
    (word/symbol_spam/color_spam) — see `packages/db/src/schema.ts`'s own
    comment for why one table, not three. Per-rule action
    (warn/delete/timeout), per-rule exemption tier (everyone through
    moderator — broadcaster is unconditionally exempt regardless of a
    rule's own setting), evaluated first-match-wins in creation order.
    New `packages/core/src/plugins/builtin/automod.ts` (`automod.check`,
    fires on every `chat.message`, seeded via migration same as
    `chat.link_guard`) + `packages/core/src/repo/automod.ts` (CRUD + a
    short-TTL enabled-rules cache, since this runs on the hottest event
    type in the system).
  - Chat-command management: `!automod add|remove|list|enable|disable`
    (mod-only) — `automod.manage`, same shape as `command.manage.ts`.
  - Dashboard management: new `/automod` page (create/list/toggle/delete),
    same CRUD-table pattern as Rewards/Bingo.
  - AI-assisted evasion detection — **already existed before this work**
    (`packages/ai/src/moderation.ts`'s `runModerationAssist`, per-persona
    `triggerConfig.moderationAssist` toggle, default off, publishes
    `moderation.flag` for a streamer's own Action to act on) — this item's
    real gap was that the toggle had **no dashboard UI** at all, only
    reachable by hand-editing a persona's raw `triggerConfig` JSON. Fixed:
    a dedicated checkbox added to the Personas page
    (`packages/dashboard/lib/personas-actions.ts`'s `withModerationAssist`),
    which always wins over whatever the JSON textarea itself claims for
    that one key.
  - Live-verified end-to-end against the real running stack: inserted a
    real `timeout`-action word rule, published a real `chat.message`
    through Redis containing the forbidden word, confirmed `core`
    dispatched real `mod.delete_message` + `mod.timeout` + `chat.send`
    OutboundCommands to `twitch` in the correct order with the correct
    payloads (Twitch's API correctly 404/400'd on the fake test message/
    user IDs used — proves the dispatch path is real and correct, not
    that the fake IDs happened to exist). Also verified: a moderator
    posting the same forbidden word triggers nothing (exemption works),
    and `!automod add` via a real chat.command event actually persists a
    new row to `automod_rules`.
- ~~**D4** Game queue system~~ — ✅ **done** as of 2026-08-07, session 4.
  Built exactly to the 2026-08-06 Q&A scope — viewer queue (not the
  song-request queue), persistent by default, configurable max size
  (default 20), `!join`/`!position`/`!queue`. New `game_queue_entries` +
  `game_queue_config` tables, `queue.join`/`queue.position`/`queue.manage`
  action steps, `/queue` dashboard page, `/overlays/queue` browser source.
  One deliberate resolution beyond the original scope: bare `!queue` (no
  args) behaves like `!position` (shows your own status) rather than
  "join" — `!join` is the dedicated join alias, so bare `!queue` needed
  its own meaning; `!queue`'s mod-only sub-commands (`next`/`remove`/
  `clear`/`max`) are gated inline inside `queue.manage`'s own execute()
  against `event.data.userLevel`, not at the trigger level, since
  `!queue`/`!queue list` need to stay everyone-permission. Live-verified
  end-to-end: real `!join` chat.command events via Redis produced correct
  position replies AND correct `overlay.trigger` pushes with the right
  `{overlay, type, data}` shape (the exact shape a prior bingo-overlay bug
  got wrong — double-checked deliberately this time); a non-mod attempting
  `!queue clear` was correctly refused.
- ~~**D5** Clips overlay~~ — ✅ **done** (see "Also shipped 2026-08-07,
  session 2" above). Decision made: both sources merged (Twitch's own
  Clips API + a locally-uploaded set), plus horizontal/vertical support
  neither this doc's original framing nor the initial design conversation
  anticipated needing until asked directly — worth noting for future D-items
  here: check whether an item has an unstated "does this need to work for
  both landscape and vertical/Shorts streaming" dimension before building.
  **Discrepancy worth knowing about**: this same item was ALSO scoped via
  Q&A on 2026-08-06 (a separate, earlier session), and that transcript's
  answer was more specific than what got built — it ties the vertical/
  horizontal split to *two separate overlay variants*, and connects
  "vertical" to the YouTube multi-broadcast Shorts concept specifically
  (spec id 530), not just "a portrait video happens to exist." What
  actually shipped is *one* overlay with a single `?orientation=` query
  param instead of two separate overlay builds — functionally covers the
  same need (a streamer can still point separate landscape/vertical
  scenes at different filtered URLs), but isn't literally what was
  scoped on 2026-08-06. Not urgent to redo — flagging so a future session
  doesn't get confused finding two different-sounding decisions for the
  same item.
- ~~**D6** End credits overlay~~ — ✅ **done** (see "Also shipped
  2026-08-07, session 2" above). Decision made: "ranked" = both points
  (all-time) and per-session activity (top chatters + recent
  subs/gifts/cheers/donations/follows), not an either/or — modeled
  directly on SogeBot's own credits overlay shape rather than inventing a
  new one.
  **Discrepancy worth knowing about, same as D5 above**: the 2026-08-06
  session scoped this differently and more narrowly — *exactly two*
  sections (Top 10 all-time points, Top 10 this-session chatters by
  message count — no recent-supporters section at all), explicitly
  "combined across all connected platforms/broadcasts" per that session's
  multi-broadcast framing. What shipped 2026-08-07 has three sections
  (added recent subs/gifts/cheers/donations/follows) based on a fresh,
  separate confirmation that the fuller SogeBot-style shape was wanted —
  a legitimate scope change, not an error, but worth knowing the original
  2026-08-06 answer was narrower if this ever needs reconciling.
- ~~**D7** Timers section~~ — ✅ **done** as of 2026-08-07, session 4.
  Confirmed genuinely UI-only, as scoped — zero backend changes. New
  `/timers` dashboard page lists every `triggerType: 'timer'` Action
  across the whole install (schedule, last run time, enabled toggle),
  reading/writing directly against `triggers`/`scheduledTriggers` via
  Drizzle (matching this dashboard's established convention for listing
  pages, not core's REST API). Full editing/creation of a timer trigger
  still happens from that Action's own edit page — this page doesn't
  duplicate that, just surfaces what already exists.
- ~~**D8** Chat overlay redesign~~ — ✅ **done** as of 2026-08-07, session 4.
  Built exactly to the 2026-08-06 Q&A scope: per-message platform badges
  on `chat-box`, all three emote services (7TV + BTTV + FFZ, not just
  one) via a new shared `/emotes.js` client-side module, and a genuinely
  separate `chat-box-horizontal` overlay (not a query-param toggle) —
  matching the original scope's explicit "two distinct overlay names, not
  one overlay with a param" decision (unlike D5, which went the
  single-overlay-plus-param route for its own landscape/vertical split —
  see D5's note above about this inconsistency; D8 correctly followed its
  own more specific 2026-08-06 answer instead of copying D5's later
  pattern). Emote lookups are client-side (confirmed live: all three
  services' APIs allow cross-origin browser requests, no key needed) via
  `?channel=`/`?twitchUserId=` query params. One real integration bug
  caught during live verification, not during the build itself: `/emotes.js`
  initially 404'd — `streamtool.js` has its own explicit Express route
   (no generic static-file passthrough exists for anything else dropped
   into `public/`), and the new shared module needed the identical
   treatment; fixed in a follow-up commit before anything shipped broken.

**Also shipped 2026-08-07, session 5 — user-requested batch, not from the
D1–D8 Tier 3 list**: five items, built in parallel via five git worktrees +
subagents, merged serially into `main` (one real conflict, in
`packages/dashboard/lib/settings-actions.ts`, from `loyalty-watchtime` and
`automod-defaults` both adding fields to the same function — resolved by
keeping both additions; one migration-numbering collision, both
`automod-defaults` and `oidc-rename` independently generating a `0031`
migration — resolved by renumbering OIDC's to `0032` and hand-fixing its
drizzle snapshot chain, verified via `drizzle-kit check`).

- **Minecraft integration** — RCON command dispatch (`packages/integrations/
  src/integrations/minecraft.ts`, new `minecraft.command` dispatch step).
  Connect-once-and-reuse the connection (not per-command), matching
  `rcon-client`'s own documented `maxPending: 1` default ("most Minecraft
  servers can only reliably process one packet at a time").
- **Kick integration** — ⚠️ best-effort, explicitly flagged as needing
  verification against a live Kick developer account before production
  use. Webhook-receiver shape (chat/follow/subscribe → this codebase's
  existing StreamEvent types), but several specifics (exact event-type
  strings, the signature-verification mechanism, delivery-id header name)
  were built from best recollection since Kick's own docs site blocks
  automated fetching — don't trust these specifics without testing
  against a real webhook delivery first.
- **Extra Life / St Jude** — docs-only. Both run on the DonorDrive
  fundraising platform, already fully covered by the existing `donordrive`
  integration (built earlier, #27) — no new code, just relabeled the
  DonorDrive card so a streamer searching for "Extra Life" finds it.
  St Jude's exact DonorDrive domain was deliberately left unspecified
  (not confirmed, not guessed).
- **Per-platform watch-time accrual rates** — was a single flat rate
  (1 pt/min) for every platform; now configurable per platform via
  Settings, still one bulk SQL statement per tick regardless of how many
  platforms are configured (a `CASE platform WHEN ... END` inside the same
  single INSERT...SELECT, not a query-per-platform loop — the whole reason
  that function is one statement instead of a per-viewer loop in the first
  place). Any platform left unconfigured keeps today's exact behavior
  (1 pt/min). YouTube's accrual remains best-effort/inactive regardless of
  its configured rate, since YouTube has no reliable per-viewer presence
  API — the Settings page field for it is labeled as such.
- **Commands page → table** — card-grid replaced with a real table (one
  row per command: name, description, enabled toggle, platform, cooldown,
  permission, linked-action link). Cooldown/permission/platform stay
  inline-editable via an expandable row (matching the AI Personas page's
  existing `<details>`-expand pattern), preserving functionality the old
  cards had rather than forcing a trip to the Action editor for common
  edits.
- **Auto-moderation rule types expanded 3 → 7** — added `caps_spam`,
  `longmessage`, `repeated_chars`, `emote_spam` (Twitch-only real emote
  data where available, a rough all-caps-word heuristic fallback
  otherwise — documented as approximate) on top of the existing `word`/
  `symbol_spam`/`color_spam`, modeled on SogeBot's real, confirmed
  defaults (fetched from SogeBot's own source, not guessed). Added a new
  `minLength` column (rules skip messages shorter than this — a 3-char
  `"!!!"` shouldn't trip `symbol_spam` for being 100% punctuation) and a
  cross-cutting **warnings-before-real-action** system (configurable
  count, default 3, 1-hour Redis-backed decay per user) — a `delete`/
  `timeout` rule warns first, only takes the real action once a violator
  is at/over the threshold, then resets their count. Live-verified
  end-to-end: a real `caps_spam` rule correctly warned twice (1/3, 2/3)
  before actually dispatching `mod.delete_message`+`mod.timeout` on the
  3rd violation, exactly as designed.
- **Keycloak → generic OIDC rename** — the underlying auth flow was
  ALREADY generic (`openid-client`'s standard OIDC discovery/PKCE, no
  Keycloak-specific dependency ever existed) — this was a naming-only
  sweep: `lib/auth/keycloak.ts` → `oidc.ts`, `/api/auth/keycloak/*` routes
  → `/api/auth/oidc/*` (a deliberate breaking change — anyone with an
  existing OIDC install must update their IdP's registered redirect URI),
  `users.keycloak_sub` column → `oidc_sub`, login/Settings page labels →
  "Single Sign-On." `REALM_URL`/`CLIENT_ID`/`CLIENT_SECRET` env vars were
  already generic and didn't need renaming — but the *wiki* had them
  documented as `KEYCLOAK_REALM_URL`/etc. (never actually matched the
  code), fixed as part of this same pass.
- **Real environment bug found and fixed while merging, worth remembering
  for future parallel-subagent batches**: the top-level `node_modules`
  symlink set up for these five worktrees pointed at the *main* repo's
  `node_modules`, which meant every worktree's own `node_modules/@streamtool/*`
  package symlinks (added ad-hoc by individual subagents trying to fix
  perceived staleness) resolved relative to node_modules' *physical*
  location (main repo), not the worktree — silently building/testing
  against main's `packages/db` instead of the worktree's own schema
  changes. Two subagents (`integrations-batch`, `oidc-rename`) noticed
  something was wrong and worked around it themselves; two others
  (`loyalty-watchtime`, `commands-table`) never hit it since their changes
  didn't touch `packages/db`; one (`automod-defaults`, which DID touch
  `packages/db`) got completely stuck on it and returned an empty report
  on its first attempt. Root-caused and fixed properly before merging: a
  real (non-symlinked) `node_modules` per worktree with `@streamtool/*`
  symlinks pointing at absolute in-worktree paths. If this pattern
  (worktrees + subagents + a workspace package that changes schema/types)
  gets used again, set up per-worktree `node_modules` this way from the
  start rather than a single shared symlink.

---


## For whoever/whatever picks this up next

**Workflow for every item**: implement → `npx biome check .` (fix
anything it flags — the Woodpecker CI pipeline enforces this, and CI has
also shown real flakiness under load, see the vitest timeout note below)
→ `npm run typecheck` (runs `tsc --build` across all backend packages;
the dashboard has its own `tsc --noEmit` under `packages/dashboard` not
covered by the root typecheck command, run it separately) → `npm run
test` → rebuild the specific docker-compose services you touched
(`docker compose build <service>` then `docker compose up -d <service>`,
from the correct worktree — see repo/branch note above) → live-verify
against the real running stack (curl the REST API directly, simulate
StreamEvents via `docker exec streamtool-redis-1 redis-cli XADD
streamtool:events:stream MAXLEN '~' 10000 '*' data '<json>'` for chat
commands/other events, connect a real WS client for overlay pushes,
screenshot the Browser pane for visual overlay changes) → commit
(Conventional Commits format: `type(scope): description` — a pre-commit
hook enforces this on both this repo and the wiki repo) → push → open a
PR → merge (the litellm Forgejo MCP tool's `merge_pull_request` reliably
returns a JSON-parse error even on success — always follow up with
`get_pull_request` to confirm `merged: true` before treating the error as
real).

**Docs**: after finishing each item, update BOTH:
1. `docs/SETUP.md` in this repo (if it's user-facing setup/usage) — has a
   "Built-in chat commands" section (§11) listing every auto-seeded
   command; keep it current when adding new ones.
2. The Forgejo wiki — **a separate git repo**, not a folder in this repo
   (neither GitHub nor Forgejo can render an in-repo folder as the Wiki
   tab; this was confirmed, not assumed). Clone
   `ssh://git@git.example.com/zoe/streamerbots.wiki.git`, edit the relevant
   `.md` page(s) (see `_Sidebar.md`/`Home.md` for the page list — likely
   candidates: `Built-in-Chat-Commands.md`, `Action-Steps-Reference.md`,
   `Overlays.md`, `Rewards-and-Loyalty.md`), commit (Conventional Commits
   — same pre-commit hook applies here), push to `main`. Don't use
   BookStack for this project's docs — a past session mixed this up;
   BookStack is a different tool entirely, unrelated to this repo's wiki.

**CI has a known flakiness pattern to watch for**: `packages/dashboard/lib/
auth/*.test.ts` (oidc, local, platform-oauth-login) can fail with
"Test timed out in 5000ms" cascading into a sibling test file's mocked db
throwing "no queued response for query #N" — this is CPU contention on
Woodpecker's limited CI container (bcryptjs hashing is single-threaded,
no native binding), not a real bug; already mitigated twice (lowering
`BCRYPT_COST` in tests, then raising `vitest.config.ts`'s `testTimeout`
to 20s) but could recur again if the suite keeps growing and CI stays
resource-constrained. If you see this exact failure shape, it's almost
certainly this, not your change — verify by running just those 3 files
locally (`npx vitest run packages/dashboard/lib/auth/`), they run in
under a second each normally.

**The `STARTER_COMMANDS` pattern** — the mechanism behind every built-in
`!command`: a single source of truth in
`packages/shared/src/starter-commands.ts` (`{command, stepType, label,
minLevel?}`), consumed by (a) a hand-written Drizzle "custom" migration
under `packages/db/drizzle/00NN_seed_*.sql` that auto-seeds it as a real
actions/triggers/action_steps row on every boot (guarded per-command by
`WHERE name = '!<command>'`, safe to re-run), and (b) the Commands page's
one-click "Starter commands" section
(`packages/dashboard/lib/actions-core.ts`'s `createStarterCommand`).
Adding a new built-in command: register the action step in
`packages/core/src/plugins/builtin.ts`, add an entry to
`STARTER_COMMANDS`, then `cd packages/db && npx drizzle-kit generate
--custom --name=seed_<whatever>` and hand-write the seed SQL following
the most recent migration in that series (`0019_seed_command_manage.sql`
as of this writing) as a template. A command that isn't
everyone-permission by default (like `!skipsong`, mod-only) is
deliberately left **out** of `STARTER_COMMANDS` — the one-click flow
always defaults to everyone-permission; wire mod-only commands via their
own migration with a `userLevel` clause in the condition tree instead
(see `0016_seed_alerts_permit_commands.sql` or `0019` for the pattern).

**Managing simple commands from chat**: `!command add|edit|remove|
cooldown|permission|enable|disable` (mod-only) exists now
(`command.manage` action step, `packages/core/src/plugins/builtin.ts`) —
it operates directly on `actions`/`triggers`/`action_steps` tables (not
through `repo.ts` wrappers) since it runs in-process inside `core`, same
as `http.ts`'s REST routes. It's deliberately restricted to commands with
exactly one `chat.send` step — refuses to touch anything more complex.
Useful reference for any future feature that needs to read/write the
condition-tree shape.

**`event.data.userLevel` gating** (the `userLevel` condition clause, used
for mod-only triggers) works for Twitch and YouTube chat events — each
connector maps its own concept of mod/vip/sub/broadcaster into
`UserLevel` (`packages/twitch/src/chat.ts`'s `resolveUserLevel`,
`packages/youtube/src/events.ts`'s equivalent). If a future platform
connector is added, it needs the same mapping or "moderator only"
triggers will silently never fire for anyone on that platform — this was
a real, previously-undiscovered gap that got fixed this session, not a
hypothetical.

**`repo.setVariable` is explicit update-then-insert, not
`onConflictDoUpdate`** — intentionally, because Postgres treats every
NULL `user_id` as distinct for uniqueness, so a naive upsert against a
global-scope (NULL `user_id`) row never conflicts with itself and
silently inserts a duplicate row on every write instead of updating.
Don't "simplify" this back to `onConflictDoUpdate` without re-reading the
comment on that function — this was a real live bug, found via `!alerts`
toggling and confirmed by inspecting the DB directly (two rows after one
on/off cycle). The `counters`/`counter_values` tables added this session
use `onConflictDoUpdate` safely instead, specifically because
`counter_values.scope_key` is `NOT NULL DEFAULT 'global'`, never actually
null — that's the distinguishing factor, not "avoid onConflictDoUpdate
everywhere."

**Two media-playback mechanisms that look redundant, but aren't**:
`dispatch.ts`'s `media.play` step (target: `tts`) and the media-request
overlay's `overlay.trigger` path are *one* deliberately-coordinated
system, not two competing ones — TTS's `resolveMedia`
(`packages/tts/src/playback.ts`) downloads audio for its own sequenced
playback queue **and** simultaneously fires the overlay trigger so the
video also renders visually in OBS. Don't consolidate/delete either side
without reading that function's comment first.

**Game-aware / current-game tracking**: `stream.category_change` (a new
StreamEvent type, Twitch-only — YouTube/TikTok have no game/category
concept) is populated via Twitch's `channel.update` EventSub subscription
(`packages/twitch/src/eventsub.ts`, `normalize.ts`'s `channelUpdate()`),
and consumed in `packages/core/src/index.ts`'s `onInboundEvent` to update
a `current_game` global variable. Any future feature that wants to know
"what game is being played right now" should read that variable
(`repo.getVariable(db, 'global', 'current_game')`), not re-derive it —
this is exactly how the `counters` feature's `resetOnGameChange` scoping
works, see `repo.ts`'s `counterScopeKey`.

**Query-param overlay customization** — the established pattern for
"tweak an overlay without editing files": read `new
URLSearchParams(location.search)` at the top of the overlay's `script.js`
IIFE, apply values as either plain JS config or (for colors) CSS custom
properties set via `document.documentElement.style.setProperty(...)`
onto variables the stylesheet already reads from. Already implemented on
`chat-box` (`?platforms=`/`?fade=`), `emote-wall`
(`?density=`/`?size=`/`?style=`), `heart-rate` (`?danger=`), `counter`
(`?id=`, required — selects which counter to display), and `alert-box`
(`?duration=`/`?bg=`/`?text=`, added this session). Grep each overlay's
`script.js` for `URLSearchParams` to see the exact pattern before adding
params to a new overlay — `sub-train` and `media-request` don't have any
yet and are reasonable next candidates if this comes up again.
