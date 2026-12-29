# Built-in Chat Commands

A fresh install auto-seeds a set of ready-to-use chat commands on first
boot. The ones that start switched on work as soon as a platform is
connected. Each is a normal action under the hood (Actions page → find it
by name to customize wording, cooldown, or platform targeting), seeded once
via a guarded database migration so deleting one on your instance doesn't
bring it back on the next deploy. Anyone who deleted one can re-add it with
one click from the Commands page's **Starter commands** section, except
`!join`, `!position`, `!queue`, `!automod` and `!airport`: for those, create an
action with the step yourself. A re-added command is switched on for all
platforms. `!moment` comes back open to everyone, so set its permission again.

See [Action Steps Reference](action-steps.md) for the underlying
action step each of these is built on.

"Starts" says whether a fresh install has the command switched on. Switch one
on or off with its toggle on the Commands page.

### General

| Command | Who | Starts | What it does |
|---|---|---|---|
| `!commands` | everyone | on | Lists every enabled command |
| `!quote`, `!quote <n>`, `!quote add <text>`, `!quote del <n>` | everyone | on | Quote system — random quote, quote by number, add/remove. Everyone can add and delete: the permission on the Commands page is for the whole command |
| `!8ball <question>` | everyone | on | Magic 8-ball |
| `!raid` | everyone | on | Chat-initiated hype message (not the platform raid event) |
| `!uptime` | everyone | on | How long the stream has been live |
| `!followage [@user]` | everyone | on | How long you (or `@user`) have followed — **Twitch only**, no equivalent public API exists on YouTube or TikTok |
| `!accountage [@user]` | everyone | on | How old your (or `@user`'s) account is — Twitch and YouTube; the `@user` target only works on Twitch (see below) |
| `!songrequest <YouTube URL>` | everyone | on | Queues a song — plays through the TTS queue (so it never overlaps a TTS line or SFX) and shows in the media-request overlay. This chat command doesn't charge points regardless of `SONG_REQUEST_COST` — that env var only gates the separate viewer-facing `public-api` song-request endpoint, see [Rewards and Loyalty](rewards-and-loyalty.md) |
| `!song` | everyone | off | Says what is playing. Silent until Now Playing is set up |
| `!translate [to:es] [text]` | everyone | off | Translates the text, or the last chat message when chat logging is on. Needs the AI service |
| `!light <colour>` | everyone | off | Sets the room lights for a moment. Silent until Room Lights is set up and allows the command |
| `!kappagen [emotes]` | everyone | off | Explodes emotes over the screen (`emote-fx` overlay) |
| `!pick <number>` | everyone | off | Votes in an open raid vote (Raid Out page) |
| `!checkvip [@user]` | everyone | off | Time left on a temporary VIP. Silent until Temporary VIP is switched on |

### Points and chat games

| Command | Who | Starts | What it does |
|---|---|---|---|
| `!balance` | everyone | on | Your points balance |
| `!give <user> <amount>` | everyone | on | Gift points to another viewer |
| `!top` | everyone | on | Points leaderboard |
| `!redeem [item name]` | everyone | on | No argument lists redeemable Rewards Store items; `!redeem <item>` redeems it — see [Rewards and Loyalty](rewards-and-loyalty.md) |
| `!roulette <amount>` | everyone | on | 50/50 wager, no house edge |
| `!duel <user> <amount>` | everyone | on | Challenges another viewer to a wager — they have 60s to `!accept`/`!decline`; 50/50 coin flip on accept, winner takes both stakes |
| `!accept` / `!decline` | everyone | on | Resolves a pending `!duel` challenge against you |
| `!votekick <user>` | everyone | on | Everyone can start/vote — no permission gate, the vote count itself is the check. Passing dispatches a real platform timeout (Twitch and YouTube). Threshold, vote window, and timeout duration are configurable on the Settings page (defaults: 5 votes / 60s window / 600s timeout). Can't be used against the connected streamer account |
| `!enter` | everyone | on | Enters the currently-open raffle, if one is open; no effect if no raffle is open |
| `!vote <n>` | everyone | on | Casts a vote for option `<n>` in the currently-open poll; no effect if no poll is open |
| `!rafflenew` | **mod-only** | on | Opens a raffle. Name, winners, entry cost and time are params of its `raffle.create` step |
| `!raffleend` / `!rafflecancel` | **mod-only** | on | Draws the winners and closes the raffle / cancels it without a draw |
| `!pollnew` | **mod-only** | on | Opens a poll. Put `question` and `options` in the params of its `poll.create` step first: without two options it only says so |
| `!pollend` / `!pollcancel` | **mod-only** | on | Closes the poll and announces the result / cancels it |
| `!bingo <n>` | **mod-only** | on | Marks square `<n>` on the shared bingo board — first completed row/column/diagonal wins |
| `!bingonew` | **mod-only** | on | Draws a fresh 5×5 board (with a free center square) from the phrase pool you author on the dashboard's Bingo page — needs at least 24 phrases in the pool |
| `!join` / `!position` | everyone | on | Joins the viewer queue / shows your spot — see [Game Queue](game-queue.md) |
| `!queue`, `!queue list` | everyone | on | Your spot / the whole queue. `!queue next`, `remove <user>`, `clear` and `max <n>` only work for moderators and the broadcaster |

### Points games

Switching a game on under Points Games also switches its commands on.

| Command | Who | Starts | What it does |
|---|---|---|---|
| `!spin [wheel]` | **mod-only** | off | Spins the prize wheel |
| `!boss [name]` | **mod-only** | off | Starts a boss fight |
| `!attack` | everyone | off | Hits the boss |
| `!heist <points>` | everyone | off | Starts or joins a heist |
| `!slots <points>` | everyone | off | Plays the slot machine |
| `!fish` | everyone | off | Casts a line |
| `!wordgame` | **mod-only** | off | Starts the five-letter word game |
| `!trivia` | **mod-only** | off | Asks a trivia question |
| `!emotegame` | **mod-only** | off | Starts guess the emote |
| `!whosthat` | **mod-only** | off | Starts who's that Pokemon |
| `!guess <answer>` | everyone | off | Answers the running guessing game |

### Screen games

These commands are switched on, but silent (and left out of `!commands`) until
the game is switched on: Catching Game, Drop Game or Stream Avatars page.

| Command | Who | Starts | What it does |
|---|---|---|---|
| `!catch [great\|ultra]` | everyone | on | Spends points on a ball and tries to catch the wild Pokemon |
| `!pokedex` | everyone | on | What you caught |
| `!drop [emote]` | everyone | on | Parachutes down to the target for points |
| `!plinko [emote]` | everyone | on | Drops through the pegs for points |
| `!jump` / `!dance` | everyone | on | Your stream avatar jumps / dances |
| `!hug <name>` | everyone | on | Hugs another avatar |
| `!hugs on\|off` | everyone | on | Allows hugs or not |
| `!outfit [name]` | everyone | on | Lists, buys and wears avatar outfits |

### Viewer features and chat on screen

The Check-in & Ranks page switches the first three on. Opening Q&A or the
canvas switches `!ask` or `!pixel` on, and the Highlight & Q&A page has a
button for `!highlight`.

| Command | Who | Starts | What it does |
|---|---|---|---|
| `!checkin` | everyone | off | Checks in once per stream and builds a streak |
| `!lurk` | everyone | off | Thanks the viewer and lists them as lurking |
| `!rank` | everyone | off | Your viewer rank |
| `!ask <question>` | everyone | off | Adds a question to the Q&A list while Q&A is open |
| `!pixel <column> <row> <colour>` | everyone | off | Paints one pixel while the canvas is open. `!pixel clear` needs a moderator |
| `!highlight <viewer>`, `!highlight off` | **mod-only** | off | Shows a viewer's last message large, or takes it down. On Twitch you can also reply to a message with `!highlight` |
| `!airport <name>`, `!airport off` | **mod-only** | on | Shows a departures board for somebody who says they are leaving (`airport` overlay), or takes it down |

### Running the stream

| Command | Who | Starts | What it does |
|---|---|---|---|
| `!alerts on` / `!alerts off` | **mod-only** | on | Mutes/unmutes the alert-box overlay's popups & FX on the fly, without disconnecting the overlay |
| `!permit <user>` | **mod-only** | on | Grants that viewer a one-time exemption from the link filter below |
| `!automod add\|remove\|list\|enable\|disable` | **mod-only** | on | Manages auto-moderation rules from chat — see [Auto-Moderation](auto-moderation.md) |
| `!command add\|edit\|remove\|cooldown\|permission\|enable\|disable` | **mod-only** | on | Manages simple text-reply commands from chat, for example `!command add discord Join us at ...`, `!command cooldown discord 30`, `!command permission discord subscriber` |
| `!moment [note]` | **mod-only** | off | Marks the moment: Twitch marker, OBS chapter, replay and clip |
| `!subathon start [time]\|pause\|resume\|add <time>\|stop` | **mod-only** | off | Runs the subathon clock; without a word it says the time left |
| `!countdown <time>\|off` | **mod-only** | off | Sets the countdown on the stream screens |
| `!panic`, `!panic off` | **mod-only** | off | The hate raid button, and undoing it |
| `!effect [name] [value]` | everyone | off | Pays points for a game effect, or lists them with no name |
| `!pausefx [on\|off]` | **mod-only** | off | Pauses or resumes all game effects and undoes what is running |
| `!skipsong` | **mod-only**, not auto-seeded | — | Skips whatever's currently playing (song, TTS line, or SFX) — add it yourself: an action with the step `song.skip` and a moderator-or-higher trigger |

Cooldowns that differ from none: `!kappagen`, `!light` and `!moment` 30s,
`!song` 10s, `!panic` and `!translate` 5s, all for the whole chat. Per viewer:
`!ask` 30s, `!rank` 15s, `!pokedex`, `!drop`, `!plinko`, `!hug`, `!checkvip`,
`!checkin` and `!lurk` 10s, `!pixel`, `!jump`, `!dance`, `!hugs` and `!outfit`
5s, `!catch` 3s.

The raffle and poll aliases on the Settings page only change which command
name the bot announces when `!rafflenew` or `!pollnew` opens one. To enter or
vote with another word, change the command name on the Commands page as well.

## Link filter

Not a `!command` — it fires on every chat message, seeded as its own
action named "Link filter (!permit enforcement)". Any message containing a
bare URL from a non-moderator gets deleted (where the platform supports it
— see below) and the poster gets a chat warning, unless they were just
`!permit`ted, which is consumed the moment they post one link. This is
deliberately narrow — just URL detection — separate from (and runs
alongside) the general auto-moderation rule engine (forbidden words, spam
detection) — see [Auto-Moderation](auto-moderation.md) for that. It is on from the
start; switch the action off on the Actions page if you don't want it. A URL
counts when it starts with `http://` or `https://`.

## Caveats worth knowing

- **`!followage`/`!accountage`'s `@user` targeting is Twitch-only.**
  YouTube's `!accountage` only checks your own account — resolving someone
  else's channel ID from a typed username needs a much costlier YouTube
  `search.list` call, so it's intentionally not wired up.
- **`!followage` may need a Twitch reconnect.** It requires the
  `moderator:read:followers` scope; an account authorized before that scope
  existed won't have it until you reconnect via the Platforms page (see
  [Connecting Twitch](../connect/twitch.md)). Until then, `!followage` replies
  with a friendly "couldn't check right now" instead of silently doing
  nothing.
- **The link filter can only delete a message on platforms that expose a
  message ID and a delete API** — currently Twitch and YouTube. On Kick
  the chat warning still fires, but the message itself can't be removed. On
  TikTok nothing happens: Croft can neither moderate nor write there.
- **Mod-only commands need the poster to actually be recognized as a
  moderator by the connector**, not just a badge existing in the abstract —
  this is read straight off the chat event that carries the message (a
  Twitch chat badge or a YouTube `authorDetails.isChatModerator` flag), no
  extra API call. Kick and TikTok chat events carry no level, so nobody can use
  mod-only commands from there, not even you.
- **TikTok viewers get no answers.** Commands typed there run, but Croft cannot
  send chat messages to TikTok.
- **`<user>` in `!give`, `!duel`, `!votekick` and `!permit`** is somebody who
  already has a points balance on the same platform. On YouTube the stored user
  name is the channel ID, so a display name is not found there.
