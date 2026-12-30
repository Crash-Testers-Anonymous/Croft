# Action Steps Reference

Every action step registered in `core`, grouped by where its logic lives.
See [Actions and Triggers](actions-and-triggers.md) for how steps chain
together into an action, [Built-in Chat Commands](chat-commands.md)
for the ready-to-use commands built on top of many of these, and
[Plugins and SDK](../develop/plugins-and-sdk.md) for the `ActionStep` interface if you're
adding your own. The live, authoritative list (including any third-party
steps) is always available at `GET /action-steps` on `core` — see
[REST API Reference](../develop/rest-api.md).

## Steps with real logic (`packages/core/src/plugins/builtin/`)

`params` are used as written: there are no placeholders for viewer names or
message text. Only an action that a [voice trigger](voice-triggers.md) runs has `{word}` and `{said}`. Many steps read the words after a chat command instead. Params
marked `?` are optional.

| Type | Params | What it does |
|---|---|---|
| `chat.send` | `message: string`, `platform?: string \| 'all'` | Sends a chat message via the target platform's connector (defaults to the triggering event's platform; `'all'` means Twitch, YouTube and Kick). TikTok has no way to send chat, so nothing arrives there. An event with no chat platform, such as a timer, needs `platform` |
| `chat.help` | `platform?: string \| 'all'` | Lists the enabled commands (without those of screen games that are off), derived live from every action's trigger (backs `!commands`) |
| `websocket.broadcast` | `payload: any` | Sends `payload` to every authenticated client on core's WS server, regardless of subscription — see [WebSocket API](../develop/websocket-api.md) |
| `variable.get` | `scope: 'global' \| 'user'`, `key: string` | Reads a stored variable, returned as `output` |
| `variable.set` | `scope`, `key`, `value` | Writes a stored variable |
| `points.add` | `amount: number` | Adds to the triggering user's loyalty balance |
| `points.subtract` | `amount: number` | Subtracts from the triggering user's loyalty balance |
| `points.redeem` | `itemId: number` | Redeems a redemption-store item for the triggering user; if the item is `fulfillmentType: 'action_trigger'`, the executor fires its `linkedActionId` next (capped at chain depth 5 — see [Actions and Triggers](actions-and-triggers.md)) |
| `redeem.command` | none | Chat-typed front door onto `points.redeem` — no args lists redeemable items, `<item name>` (matched from `commandArgs`) redeems it; backs `!redeem` |
| `points.balance` | none | Replies with the triggering user's balance, using the configured currency label |
| `points.give` | none | `!give <user> <amount>` — transfers points to a named recipient, resolved via a local username→loyalty-account lookup (no platform API call) |
| `points.leaderboard` | `limit?: number` | Replies with the top N balances (default 5, at most 10) |
| `quote.command` | none | `!quote` (random), `!quote <n>`, `!quote add <text>`, `!quote del <n>` — full quote system in one step |
| `game.8ball` | none | Magic 8-ball reply |
| `game.roulette` | none | `!roulette <amount>` — 50/50 wager against the user's own balance, no house edge |
| `game.raid` | none | Chat-initiated hype message (not the platform raid `StreamEvent`) |
| `game.duel` | `platform?: string \| 'all'` | `!duel <user> <amount>` — issues a wager challenge, pending in Redis (60s TTL, one per target). Rejects malformed usage, self-duels, an unaffordable wager, or a target with an already-pending challenge |
| `game.duel_accept` / `game.duel_decline` | `platform?: string \| 'all'` | Resolves a pending challenge against the triggering user — accept re-checks both sides' balance, coin-flips, and transfers the wager via `points.transfer`'s underlying logic; decline just clears it |
| `game.votekick` | `platform?: string \| 'all'` | `!votekick <user>` — records a vote (deduped per voter, TTL'd to the configurable window); once the configurable threshold is reached, dispatches a real `mod.timeout` and announces the pass. Refuses a vote against the connected streamer account |
| `game.bingo_new` | `platform?: string \| 'all'` | `!bingonew` — mod/broadcaster-only. Draws a fresh 5x5 board (free center square) from the streamer-authored phrase pool; replies with an error if the pool has fewer than 24 phrases |
| `game.bingo_mark` | `platform?: string \| 'all'` | `!bingo <n>` — mod/broadcaster-only. Marks square `n`, checks for a completed row/column/diagonal, announces + fires `overlay.trigger` (`name: 'bingo'`) on a win |
| `raffle.create` | `name?, winnerCount?, subMultiplier?, entryCost?, durationSeconds?, winnerMessage?` | Opens a raffle (only one open at a time), announces it and pushes `overlay.trigger` `raffle.open` to the `raffle` overlay — backs `!rafflenew`. With a time it closes and draws by itself when that is over. The Dashboard's Raffles page does the same, in every connected chat |
| `raffle.enter` | none | Enters the triggering user into the open raffle — backs `!enter`; pushes `raffle.update` with the new entry count |
| `raffle.close` | none | Draws weighted winner(s) from current entries and announces them (backs `!raffleend`), pushes `raffle.winner` then `raffle.close` to the overlay |
| `raffle.cancel` | none | Cancels the open raffle without drawing (backs `!rafflecancel`), pushes `raffle.cancel`. Entry costs are not given back |
| `poll.create` | `question?, options?: string[], subMultiplier?, durationSeconds?` | Opens a poll (needs ≥2 options, only one open at a time), announces it and pushes `poll.open` — backs `!pollnew`. With a time it closes by itself, like a raffle, and the Dashboard's Polls page does the same |
| `poll.vote` | none | Records the triggering user's vote for the option number given as a chat arg — backs `!vote <n>`; pushes `poll.update` with new vote totals |
| `poll.close` | none | Closes the open poll and announces the result (backs `!pollend`), pushes `poll.close` with final totals and winning option index(es) |
| `poll.cancel` | none | Cancels the open poll without a result (backs `!pollcancel`), pushes `poll.cancel` |
| `stream.uptime` | `platform?: string \| 'all'` | Replies with how long the current session has been live, reading the open `stream_sessions` row |
| `stream.followage` | none | Sends a `twitch.followage` command — doesn't reply directly, since only the platform service holds the OAuth needed to answer. Twitch-only; replies with an explanation on any other platform |
| `stream.accountage` | none | Sends a `twitch.accountage`/`youtube.accountage` command, answered by that service — Twitch and YouTube only |
| `alerts.toggle` | none | `!alerts on\|off` — writes the global `alerts_enabled` variable that the `overlays` service polls to mute/unmute the alert-box overlay's popups & FX |
| `permit.grant` | none | `!permit <user>` — resolves the target via the same local username lookup as `points.give`, grants a one-time exemption from `chat.link_guard` below |
| `chat.link_guard` | none | Fires on `chat.message` — deletes (where the platform supports it) and warns on a bare URL from a non-moderator, unless they hold an active permit (consumed on use). A deliberately narrow slice of moderation, not a full rule engine |
| `discord.reply` | `message: string` | Bot-authenticated reply to whichever Discord channel triggered the action — zero channel param needed, pulled straight off the triggering event's `channelId` (only meaningful on a Discord-originated trigger; no-ops on any other platform). Dispatches `discord.send` under the hood with that channelId, which routes through the bot's own identity instead of a webhook |
| `counter.increment` | `counterId: number`, `amount?: number` (default 1) | Adds to a named counter (deaths, wins, ...), replies `<name>: <value>`, and pushes `counter.update` to the `counter` overlay — see [Overlays](overlays.md) |
| `counter.decrement` | `counterId: number`, `amount?: number` (default 1) | Same as `counter.increment` with the sign flipped |
| `counter.reset` | `counterId: number` | Zeroes a counter's current scope (global, or the current game if it's set to track separately per game) |
| `counter.get` | `counterId: number` | Replies with the current value without changing it |
| `delay` | `ms: number` | Pauses the chain — capped at 5 minutes (`MAX_DELAY_MS`) so a bad/malicious action can't stall the event-handling pool forever |
| `conditional` | `field: string`, `equals: any` | Compares `event.data[field] === equals`. When it does not match, the rest of the list is skipped: the steps after it in the action, or in the `random` branch it is in |
| `http.request` | `url: string`, `method?: string`, `body?: any` | Outbound HTTP call (default `GET`, `body` is sent as JSON), 10s timeout. SSRF-guarded — `assertPublicHttpUrl` blocks internal/private targets |
| `code.execute` | `code: string` | Runs JS (5s limit) with `event`, `variables.get/set`, and `emit` available — see `packages/shared/src/sandbox.ts`. This is not a security boundary: only run code you trust |

### More chat and command steps

| Type | Params | What it does |
|---|---|---|
| `command.manage` | none | `!command add\|edit\|remove\|cooldown\|permission\|enable\|disable` — manages text-reply commands from chat. `edit` and `remove` only touch actions with a single `chat.send` step |
| `automod.check` | none | Runs on `chat.message`: checks the message against the auto-moderation rules and takes the action of the first one it trips — see [Auto-Moderation](auto-moderation.md) |
| `automod.manage` | none | `!automod add\|remove\|list\|enable\|disable` |
| `queue.join` / `queue.position` / `queue.manage` | none | The viewer queue behind `!join`, `!position` and `!queue` — see [Game Queue](game-queue.md) |
| `song.request` | none | `!songrequest <YouTube URL>` — records the request and dispatches `media.play`, free of charge |
| `song.skip` | none | Skips what is playing (dispatches `queue.skip`) and says so. Does not check the user level: give its trigger one |
| `song.current` | none | Says what is playing according to the now-playing overlay's sources. Silent until Now Playing is set up |
| `translate.command` | none | `!translate [to:es] [text]` — without text, the last chat message of the past 10 minutes (needs chat logging). Links and text an automod rule would catch are not translated |
| `translate.auto` | none | Runs on `chat.message`: translates foreign chat. Does nothing until automatic translation is switched on (Captions page) |
| `lights.colour` | none | `!light <colour>` — sets the room lights for a moment. Silent until Room Lights is set up and the command is allowed there |
| `stream.set_title` | `title?: string`, `verticalTitle?: string`, `game?: string` (Twitch, by name) | Sets the stream title on Twitch, YouTube and Kick, where connected; without `title` it uses the words after the command |

### Flow, timers and moments

| Type | Params | What it does |
|---|---|---|
| `random` | `branches: Array<{ weight?: number, label?: string, steps: Step[] }>` | Picks one branch by weight (default 1) and runs its steps |
| `action.run` | `actionId: number` | Runs another action. Loops are refused, a chain stops at 5 levels, an action that is switched off is skipped |
| `chat.rotate` | `messages: string[]`, `platform?: string \| 'all'` | Posts the next message of a list each time. On a timer it posts to Twitch, YouTube and Kick |
| `moment.mark` | `description?`, `marker?`, `chapter?`, `replay?`, `clip?` (booleans, default true), `discordWebhook?`, `discordPurpose?` | Marks the moment: Twitch marker, OBS recording chapter, replay buffer and Twitch clip, with the clip posted to Discord (purpose `clips` when that is mapped). Without `description` it uses the words after the command |
| `subathon.control` | `command?: 'start' \| 'pause' \| 'resume' \| 'add' \| 'stop'`, `duration?: string` (like `5m`) | Runs the subathon clock. Params win over the chat arguments; from chat arguments only mods are accepted |
| `countdown.control` | `duration?: string` (up to 24h, or `off`) | Sets the countdown on the `screens` overlay, same rules |

### Overlay effects, chat features and viewer features

| Type | Params | What it does |
|---|---|---|
| `fx.start` | `effect: 'confetti' \| 'fireworks' \| 'hearts' \| 'kappagen'` (default `confetti`), `seconds?: number` (1-30) | Starts an effect on the `emote-fx` overlay |
| `fx.kappagen` | none | The kappagen effect with the emotes of the message, backs `!kappagen` |
| `shoutout.card` | `user?: string` | Queues a card on the `shoutout` overlay for `user`, else the first word after the command, else whoever raided |
| `departure.show` | none | `!airport <name>` / `!airport off` — shows or hides the `airport` overlay. A name that an automod word rule matches is shown as "Somebody" |
| `highlight.show` | none | `!highlight` — shows the replied-to message (Twitch) or a named viewer's last message on the `highlight` overlay; `off` hides it |
| `highlight.hide` | none | Hides the highlight |
| `qna.ask` | none | `!ask <question>`, or a channel point reward's text — adds a question while Q&A is open |
| `qna.next` | none | Shows the next question on the `highlight` overlay |
| `pixel.paint` | none | `!pixel <column> <row> <colour>`, or a channel point reward's text — paints while the canvas is open. `!pixel clear` is for mods |
| `toy.play` | `toy: 'tomatoes' \| 'roses' \| 'bad-connection' \| 'barrel-roll' \| 'game-boy' \| 'wasted'`, `count?` (1-50, default 12), `seconds?` (2-30, default 6), `title?`, `sceneName?`, `sourceName?` | Plays a toy on the `screen-toys` overlay. With OBS connected, `barrel-roll` turns the named source, in `sceneName` or without it in every scene that has it, and `game-boy` shows the named camera |
| `badge.grant` / `badge.revoke` | `badge: string`, `from?: 'sender' \| 'argument'` | Gives or takes one of your own chat badges, for the viewer who triggered it or the one named after the command |
| `checkin.claim` | none | Daily check-in for `!checkin` or the channel point reward named on the Check-in & Ranks page |
| `lurk.start` / `lurk.return` | none | Lists a viewer as lurking (`!lurk`); welcomes them back on their next message |
| `rank.show` | none | `!rank` — the viewer's rank |
| `walkon.play` | none | Runs on chat: plays a viewer's walk-on, once per stream |

### Points games and screen games

These do nothing until the game is switched on (Points Games, Prize Wheel,
Catching Game, Drop Game and Stream Avatars pages).

| Type | Params | What it does |
|---|---|---|
| `wheel.spin` | `wheel?: string` | Spins the named prize wheel, else the one named after the command |
| `boss.start` | `name?: string` | Starts a boss fight |
| `boss.attack` | none | Hits the boss |
| `heist.join` | none | Starts or joins a heist with the stake typed after the command |
| `slots.play` | none | Plays the slot machine with the bet typed after the command |
| `fishing.cast` | none | Casts a line |
| `word.start` / `trivia.start` / `emote.start` / `pokemon.start` | none | Starts a guessing game; only one runs at a time |
| `guess.submit` | none | `!guess <answer>` — answers the running guessing game |
| `game.cancel` | `game: 'wheel' \| 'boss' \| 'heist' \| 'slots' \| 'fishing' \| 'word' \| 'trivia' \| 'emote' \| 'pokemon'` | Stops that game's running and waiting rounds and gives stakes back |
| `catch.spawn` | none | Lets a wild Pokemon appear |
| `catch.throw` | none | `!catch [great\|ultra]` — throws a ball |
| `catch.pokedex` | none | `!pokedex` — how many species the viewer caught |
| `drop.parachute` / `drop.plinko` | none | One drop for the viewer (`!drop`, `!plinko`) |
| `avatar.jump` / `avatar.dance` / `avatar.hug` | none | Moves the viewer's stream avatar |
| `avatar.hugs` | none | `!hugs on\|off` — allow hugs or not |
| `avatar.outfit` | none | `!outfit [name]` — lists, buys and wears outfits |
| `avatar.seen` | none | Runs on chat: walks the viewer's avatar in |
| `screen.block` | none | Runs on ban, timeout and unban: keeps that viewer off the screen games, or lets them back |

### Game effects

See [Built-in Chat Commands](chat-commands.md) for `!effect` and `!pausefx`.

| Type | Params | What it does |
|---|---|---|
| `game.effect` | `effect?: string` | Asks for a game effect and pays with points; without `effect` it reads the words after the command, and lists the effects when there are none |
| `game.effect.pause` | `paused?: boolean` | Pauses or resumes all game effects. From chat only for mods |

### Twitch tools (`packages/core/src/twitch-tools/steps.ts`)

| Type | Params | What it does |
|---|---|---|
| `raidout.vote` | none | `!pick <number>` — votes in the open raid vote |
| `raidout.start` | `channel?: string` | Raids a channel, else the one named after the command. Does not check the user level |
| `raidout.cancel` | none | Cancels the raid or the vote |
| `panic.command` | `mode?: 'on' \| 'off'` | The panic button; `!panic off` undoes it. Does not check the user level |
| `vip.grant` | `minutes?: number` | Gives the triggering viewer a temporary VIP; gives redeemed points back when it cannot |
| `vip.check` | none | `!checkvip [@user]` — time left on a temporary VIP |

## Dispatch-only steps (`packages/core/src/plugins/dispatch.ts`)

Core never calls Twitch/YouTube/Discord/OBS/etc APIs directly — these steps
publish an `OutboundCommand` on `streamtool:commands` and the owning
connector/integration service picks it up (see [Architecture](../develop/architecture.md)).
The step's `params` are the command's payload. A dispatched step counts as
done once the command is sent; its result does not come back to the action.
Failures of `obs.command`, `obs.raw`, `twitch.marker`, `twitch.create_clip`
and `moment.mark` do show in Run History.

| Type | Target service | What it does |
|---|---|---|
| `obs.command` | `integrations` | OBS WebSocket command. `action` is one of `SetCurrentProgramScene`, `SetSceneItemEnabled`, `SetSourceFilterEnabled`, `SetInputMute`, `ToggleInputMute`, `SetInputVolume`, `SetText`, `RestartMedia`, `SaveReplayBuffer`, `CreateRecordChapter`, `StartStream`, `StopStream`, `StartRecord`, `StopRecord`, next to that request's own fields |
| `obs.raw` | `integrations` | Any OBS WebSocket request (`requestType`, `requestData`). Only the owner can add it in the dashboard |
| `vtubestudio.command` | `integrations` | VTube Studio command. `command` is `TriggerHotkey`, `InjectParameterData`, `SetCurrentModel`, `MoveModel` or `SetExpression` (`expressionFile`, `active`; for a face that has to go off again), next to that request's own fields |
| `voicemod.command` | `integrations` | Voicemod command. `command` is `selectVoice`, `unloadVoice`, `toggleVoiceChanger` or `playSound` |
| `soundboard.play` / `soundboard.stop` / `soundboard.mute` | `integrations` | Plays a `sound` of the Soundboard app by its id, stops all of them, or mutes it (`muted: true` or `false`; without it: switches) |
| `minecraft.command` | `integrations` | Runs a raw `command` on the Minecraft server over RCON |
| `liveprofessor.command` | `integrations` | LiveProfessor `action`: `RecallGlobalSnapshotByIndex` (`index`), `RecallGlobalSnapshotByName` (`name`), `RecallNextGlobalSnapshot`, `RecallPreviousGlobalSnapshot`, `RecallViewSet` (`index`), `RecallCue` (`cueNumber`, `listNumber`), `CueListFireNext`, `CueListFirePrevious`, `CueListStepUp`, `CueListStepDown`, `CueListGoToTop`, `CueListStopAll`, `BypassSelectedPlugin`, `EnableSelectedPlugin` |
| `x32.command` | `integrations` | Behringer/Midas X32 `action` on the console named in `mixer`: `ChannelMute`, `ChannelUnmute`, `ChannelFader`, `MainMute`, `MainUnmute`, `MainFader`, `SceneRecall`, `CueRecall`, `SnippetRecall`, with `channel`, `level` or `index` |
| `osc.send` | `integrations` | Sends an OSC message (`address`, `args`) to the configured target with the label `target` |
| `discord.send` | `integrations` | Posts a Discord message — `payload.webhook` (name) posts via a configured webhook (original behavior); `payload.channelId` or `payload.purpose` (resolved against the integration's `channels[]` mapping) instead posts bot-authenticated, as the bot's own identity, required for it to actually reply/react as itself |
| `websocket.client.send` | `integrations` | Sends `payload` as JSON through the configured generic WebSocket client named `instance` |
| `mod.timeout` | dynamic (routes to the event's own platform) | Times out a user (`userId`, `durationSeconds`, `reason`) — YouTube maps this to a timed ban since it has no native timeout |
| `mod.ban` | dynamic | Bans a user (`userId`) |
| `mod.unban` | dynamic | Unbans a user (`userId`). On YouTube a permanent ban needs its `banId` |
| `mod.delete_message` | dynamic | Deletes a chat message (needs a `messageId`). Works on Twitch and YouTube |
| `stream.update_info` | dynamic | Updates the stream `title`, and `gameId` on Twitch or `description`/`categoryId` on YouTube. `stream.set_title` above sets the title everywhere at once |
| `twitch.start_commercial` | `twitch` | Starts an ad break (`length` in seconds, default 30) |
| `twitch.shoutout` | `twitch` | Sends a Twitch Shoutout (`toBroadcasterId`) |
| `twitch.create_clip` | `twitch` | Creates a clip of the last ~30s |
| `twitch.marker` | `twitch` | Sets a stream marker (`description`); Twitch accepts it only while live |
| `twitch.prediction.create` | `twitch` | Creates a Twitch Prediction (`title`, `outcomes`, `predictionWindowSeconds`) |
| `twitch.prediction.resolve` | `twitch` | Locks/resolves a Twitch Prediction (`predictionId`, `status`: `RESOLVED`, `CANCELED` or `LOCKED`, `winningOutcomeId`) |
| `twitch.poll.create` | `twitch` | Creates a Twitch Poll (`title`, `choices`, `durationSeconds`) |
| `ollama.prompt` | `ai` | Sends `prompt` to the persona `personaId`. The generated text does not come back to the action and is not posted anywhere |
| `tts.speak` | `tts` | Queues `text` for TTS playback; optional `engine`, `voiceId` and `priority` (`alert`, `event` or `chat`) |
| `sfx.play` | `tts` | Queues a sound from the SFX library, by its `sfxId` |
| `media.play` | `tts` | Fetches a YouTube `url` (at most 10 minutes long) via `yt-dlp` and queues it for playback — also fires an `overlay.trigger` so the video renders visually in OBS via the media-request overlay. This is one coordinated system (TTS owns sequenced audio playback, the overlay shows the muted visual), not two competing playback paths, even though it looks that way from the two call sites |
| `rcon.command` | `integrations` | Runs a raw command on a server of the `rcon` integration (`server`, `command`) |
| `bluesky.post` | `integrations` | Posts `message` to Bluesky. Mentions are off unless `allowMentions` is true |
| `mastodon.post` | `integrations` | Posts `message` to Mastodon, same |
| `queue.skip` | `tts` | Skips whatever's currently playing — a TTS line, an SFX cue, or a song, since all three share one sequenced queue |
| `overlay.trigger` | `overlays` | Fires an event to overlay WS clients: `overlay` (the name; without it every built-in overlay gets the event), `type`, `data` |

"dynamic" targets route to an explicit `params.platform`, else to whichever
connector owns the triggering event (`context.event.platform`). When neither
has one, for example on a timer without `platform`, the step fails. Kick
always fails here: Croft cannot moderate there. TikTok ignores these commands.
