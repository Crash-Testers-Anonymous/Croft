# Action Steps Reference

Every action step registered in `core`, grouped by where its logic lives.
See [Actions and Triggers](Actions-and-Triggers) for how steps chain
together into an action, [Built-in Chat Commands](Built-in-Chat-Commands)
for the ready-to-use commands built on top of many of these, and
[Plugins and SDK](Plugins-and-SDK) for the `ActionStep` interface if you're
adding your own. The live, authoritative list (including any third-party
steps) is always available at `GET /action-steps` on `core` — see
[REST API Reference](REST-API-Reference).

## Steps with real logic (`packages/core/src/plugins/builtin.ts`)

| Type | Params | What it does |
|---|---|---|
| `chat.send` | `message: string`, `platform?: string \| 'all'` | Sends a chat message via the target platform's connector (defaults to the triggering event's platform; `'all'` fans out to twitch/youtube/tiktok) |
| `chat.help` | `platform?: string \| 'all'` | Lists every enabled command, derived live from every action's trigger (backs `!commands`) |
| `websocket.broadcast` | `payload: any` | Sends `payload` to every authenticated client on core's WS server, regardless of subscription — see [WebSocket API](WebSocket-API) |
| `variable.get` | `scope: 'global' \| 'user'`, `key: string` | Reads a stored variable, returned as `output` |
| `variable.set` | `scope`, `key`, `value` | Writes a stored variable |
| `points.add` | `amount: number` | Adds to the triggering user's loyalty balance |
| `points.subtract` | `amount: number` | Subtracts from the triggering user's loyalty balance |
| `points.redeem` | `itemId: number` | Redeems a redemption-store item for the triggering user; if the item is `fulfillmentType: 'action_trigger'`, the executor fires its `linkedActionId` next (capped at chain depth 5 — see [Actions and Triggers](Actions-and-Triggers)) |
| `redeem.command` | none | Chat-typed front door onto `points.redeem` — no args lists redeemable items, `<item name>` (matched from `commandArgs`) redeems it; backs `!redeem` |
| `points.balance` | none | Replies with the triggering user's balance, using the configured currency label |
| `points.give` | none | `!give <user> <amount>` — transfers points to a named recipient, resolved via a local username→loyalty-account lookup (no platform API call) |
| `points.leaderboard` | `limit?: number` | Replies with the top N balances |
| `quote.command` | none | `!quote` (random), `!quote <n>`, `!quote add <text>`, `!quote del <n>` — full quote system in one step |
| `game.8ball` | none | Magic 8-ball reply |
| `game.roulette` | none | `!roulette <amount>` — 50/50 wager against the user's own balance, no house edge |
| `game.raid` | none | Chat-initiated hype message (not the platform raid `StreamEvent`) |
| `game.duel` | `platform?: string \| 'all'` | `!duel <user> <amount>` — issues a wager challenge, pending in Redis (60s TTL, one per target). Rejects malformed usage, self-duels, an unaffordable wager, or a target with an already-pending challenge |
| `game.duel_accept` / `game.duel_decline` | `platform?: string \| 'all'` | Resolves a pending challenge against the triggering user — accept re-checks both sides' balance, coin-flips, and transfers the wager via `points.transfer`'s underlying logic; decline just clears it |
| `game.votekick` | `platform?: string \| 'all'` | `!votekick <user>` — records a vote (deduped per voter, TTL'd to the configurable window); once the configurable threshold is reached, dispatches a real `mod.timeout` and announces the pass. Refuses a vote against the connected streamer account |
| `game.bingo_new` | `platform?: string \| 'all'` | `!bingonew` — mod/broadcaster-only. Draws a fresh 5x5 board (free center square) from the streamer-authored phrase pool; replies with an error if the pool has fewer than 24 phrases |
| `game.bingo_mark` | `platform?: string \| 'all'` | `!bingo <n>` — mod/broadcaster-only. Marks square `n`, checks for a completed row/column/diagonal, announces + fires `overlay.trigger` (`name: 'bingo'`) on a win |
| `raffle.create` | `name?, winnerCount?, subMultiplier?, entryCost?, durationSeconds?, winnerMessage?` | Opens a raffle (only one open at a time), pushes `overlay.trigger` `raffle.open` to the `raffle` overlay — triggered from the Dashboard's Raffles page, not a chat command |
| `raffle.enter` | none | Enters the triggering user into the open raffle — backs the configurable `!enter`-style alias (see [Built-in Chat Commands](Built-in-Chat-Commands)); pushes `raffle.update` with the new entry count |
| `raffle.close` | none | Draws weighted winner(s) from current entries, pushes `raffle.winner` then `raffle.close` to the overlay |
| `raffle.cancel` | none | Cancels the open raffle without drawing, pushes `raffle.cancel` |
| `poll.create` | `question?, options?: string[], subMultiplier?, durationSeconds?` | Opens a poll (needs ≥2 options, only one open at a time), pushes `poll.open` — triggered from the Dashboard's Polls page |
| `poll.vote` | none | Records the triggering user's vote for the option number given as a chat arg — backs the configurable `!vote <n>`-style alias; pushes `poll.update` with new vote totals |
| `poll.close` | none | Closes the open poll, pushes `poll.close` with final totals and winning option index(es) |
| `poll.cancel` | none | Cancels the open poll without a result, pushes `poll.cancel` |
| `stream.uptime` | `platform?: string \| 'all'` | Replies with how long the current session has been live, reading the open `stream_sessions` row |
| `stream.followage` | none | Dispatches `twitch.followage` (see below) — doesn't reply directly, since only the platform service holds the OAuth needed to answer. Twitch-only; replies with an explanation on any other platform |
| `stream.accountage` | none | Dispatches `twitch.accountage`/`youtube.accountage` — Twitch and YouTube only |
| `alerts.toggle` | none | `!alerts on\|off` — writes the global `alerts_enabled` variable that the `overlays` service polls to mute/unmute the alert-box overlay's popups & FX |
| `permit.grant` | none | `!permit <user>` — resolves the target via the same local username lookup as `points.give`, grants a one-time exemption from `chat.link_guard` below |
| `chat.link_guard` | none | Fires on `chat.message` — deletes (where the platform supports it) and warns on a bare URL from a non-moderator, unless they hold an active permit (consumed on use). A deliberately narrow slice of moderation, not a full rule engine |
| `discord.reply` | `message: string` | Bot-authenticated reply to whichever Discord channel triggered the action — zero channel param needed, pulled straight off the triggering event's `channelId` (only meaningful on a Discord-originated trigger; no-ops on any other platform). Dispatches `discord.send` under the hood with that channelId, which routes through the bot's own identity instead of a webhook |
| `counter.increment` | `counterId: number`, `amount?: number` (default 1) | Adds to a named counter (deaths, wins, ...), replies `<name>: <value>`, and pushes `counter.update` to the `counter` overlay — see [Overlays](Overlays) |
| `counter.decrement` | `counterId: number`, `amount?: number` (default 1) | Same as `counter.increment` with the sign flipped |
| `counter.reset` | `counterId: number` | Zeroes a counter's current scope (global, or the current game if it's set to track separately per game) |
| `counter.get` | `counterId: number` | Replies with the current value without changing it |
| `delay` | `ms: number` | Pauses the chain — capped at 5 minutes (`MAX_DELAY_MS`) so a bad/malicious action can't stall the event-handling pool forever |
| `conditional` | `field: string`, `equals: any` | Compares `event.data[field] === equals`, returns `{ matched: boolean }` as `output` (steps after it don't currently auto-skip on a false match — branch by checking `output.matched` in a `code.execute` step, or via separate triggers) |
| `http.request` | `url: string`, `method?: string`, `body?: any` | Outbound HTTP call, 10s timeout. SSRF-guarded — `assertPublicHttpUrl` blocks internal/private targets |
| `code.execute` | `code: string` | Runs sandboxed JS with `event`, `variables.get/set`, and `emit` available — see `packages/shared/src/sandbox.ts` |

## Dispatch-only steps (`packages/core/src/plugins/dispatch.ts`)

Core never calls Twitch/YouTube/Discord/OBS/etc APIs directly — these steps
publish an `OutboundCommand` on `streamtool:commands` and the owning
connector/integration service picks it up (see [Architecture](Architecture)).

| Type | Target service | What it does |
|---|---|---|
| `obs.command` | `integrations` | OBS WebSocket command (scene/source/stream control) |
| `vtubestudio.command` | `integrations` | VTube Studio command (hotkey/model/param) |
| `osc.send` | `integrations` | Sends an OSC message to a configured target |
| `discord.send` | `integrations` | Posts a Discord message — `payload.webhook` (name) posts via a configured webhook (original behavior); `payload.channelId` or `payload.purpose` (resolved against the integration's `channels[]` mapping) instead posts bot-authenticated, as the bot's own identity, required for it to actually reply/react as itself |
| `websocket.client.send` | `integrations` | Sends through a configured generic WebSocket client |
| `mod.timeout` | dynamic (routes to the event's own platform) | Times out a user — YouTube maps this to a timed ban since it has no native timeout |
| `mod.ban` | dynamic | Bans a user |
| `mod.unban` | dynamic | Unbans a user |
| `mod.delete_message` | dynamic | Deletes a chat message (needs a `messageId` — Twitch and YouTube populate one on chat events, TikTok doesn't) |
| `stream.update_info` | dynamic | Updates stream title/category |
| `twitch.start_commercial` | `twitch` | Starts an ad break |
| `twitch.shoutout` | `twitch` | Sends a Twitch Shoutout |
| `twitch.create_clip` | `twitch` | Creates a clip of the last ~30s |
| `twitch.prediction.create` | `twitch` | Creates a Twitch Prediction |
| `twitch.prediction.resolve` | `twitch` | Locks/resolves a Twitch Prediction |
| `twitch.poll.create` | `twitch` | Creates a Twitch Poll |
| `twitch.followage` | `twitch` | Looks up how long a user has followed via Helix, replies in chat — dispatched by `stream.followage` |
| `twitch.accountage` | `twitch` | Looks up account creation date via Helix, replies in chat — dispatched by `stream.accountage` |
| `youtube.accountage` | `youtube` | Looks up channel creation date, replies in chat — dispatched by `stream.accountage` |
| `ollama.prompt` | `ai` | Sends a prompt to a persona, awaits generated text |
| `tts.speak` | `tts` | Queues text for TTS playback |
| `sfx.play` | `tts` | Queues an SFX file for playback |
| `media.play` | `tts` | Fetches a YouTube URL via `yt-dlp` and queues it for playback — also fires an `overlay.trigger` so the video renders visually in OBS via the media-request overlay. This is one coordinated system (TTS owns sequenced audio playback, the overlay shows the muted visual), not two competing playback paths, even though it looks that way from the two call sites |
| `rcon.command` | `integrations` | Runs a raw command on a server of the `rcon` integration (`server`, `command`) |
| `queue.skip` | `tts` | Skips whatever's currently playing — a TTS line, an SFX cue, or a song, since all three share one sequenced queue |
| `overlay.trigger` | `overlays` | Fires a named event to overlay WS clients |

"dynamic" targets route to whichever connector owns the triggering event
(`context.event.platform`), or an explicit `params.platform` override, or
fall back to the `target` shown above if neither resolves.
