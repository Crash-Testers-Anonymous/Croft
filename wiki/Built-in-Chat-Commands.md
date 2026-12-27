# Built-in Chat Commands

A fresh install auto-seeds a set of ready-to-use chat commands on first
boot — no dashboard setup required, they just work as soon as a platform is
connected. Each is a normal action under the hood (Actions page → find it
by name to customize wording, cooldown, or platform targeting), seeded once
via a guarded database migration so deleting one on your instance doesn't
bring it back on the next deploy. Anyone who deleted one, or whose instance
predates a given command being added here, can re-add it with one click
from the Commands page's **Starter commands** section.

See [Action Steps Reference](Action-Steps-Reference) for the underlying
action step each of these is built on.

| Command | Who | What it does |
|---|---|---|
| `!commands` | everyone | Lists every enabled command |
| `!quote`, `!quote <n>`, `!quote add <text>`, `!quote del <n>` | everyone (add/del typically restricted via the Actions page if you want) | Quote system — random quote, quote by number, add/remove |
| `!8ball <question>` | everyone | Magic 8-ball |
| `!balance` | everyone | Your points balance |
| `!give <user> <amount>` | everyone | Gift points to another viewer |
| `!top` | everyone | Points leaderboard |
| `!roulette <amount>` | everyone | 50/50 wager, no house edge |
| `!raid` | everyone | Chat-initiated hype message (not the platform raid event) |
| `!duel <user> <amount>` | everyone | Challenges another viewer to a wager — they have 60s to `!accept`/`!decline`; 50/50 coin flip on accept, winner takes both stakes |
| `!accept` / `!decline` | everyone | Resolves a pending `!duel` challenge against you |
| `!votekick <user>` | everyone | Everyone can start/vote — no permission gate, the vote count itself is the check. Passing dispatches a real platform timeout. Threshold, vote window, and timeout duration are configurable on the Settings page (defaults: 5 votes / 60s window / 600s timeout). Can't be used against the connected streamer account |
| `!bingo <n>` | **mod-only** | Marks square `<n>` on the shared bingo board — first completed row/column/diagonal wins |
| `!bingonew` | **mod-only** | Draws a fresh 5×5 board (with a free center square) from the phrase pool you author on the dashboard's Bingo page — needs at least 24 phrases in the pool |
| `!enter` | everyone | Enters the currently-open raffle, if one is open — alias configurable on the Settings page (`raffleEnterAliases`, default just `enter`); no effect if no raffle is open. Starting/closing a raffle is a Dashboard action (Raffles page), not a chat command |
| `!vote <n>` | everyone | Casts a vote for option `<n>` in the currently-open poll — alias configurable (`pollVoteAliases`, default just `vote`); no effect if no poll is open. Starting/closing a poll is a Dashboard action (Polls page), not a chat command |
| `!uptime` | everyone | How long the stream has been live |
| `!followage [@user]` | everyone | How long you (or `@user`) have followed — **Twitch only**, no equivalent public API exists on YouTube or TikTok |
| `!accountage [@user]` | everyone | How old your (or `@user`'s) account is — Twitch and YouTube; the `@user` target only works on Twitch (see below) |
| `!redeem [item name]` | everyone | No argument lists redeemable Rewards Store items; `!redeem <item>` redeems it — see [Rewards and Loyalty](Rewards-and-Loyalty) |
| `!effect [name] [value]` | everyone | Pays points for a game effect, or lists them with no name. Not added by default; add it under Starter commands |
| `!pausefx [on\|off]` | mods | Pauses or resumes all game effects and undoes what is running. Not added by default |
| `!songrequest <YouTube URL>` | everyone | Queues a song — plays through the TTS queue (so it never overlaps a TTS line or SFX) and shows in the media-request overlay. This chat command doesn't charge points regardless of `SONG_REQUEST_COST` — that env var only gates the separate viewer-facing `public-api` song-request endpoint, see [Rewards and Loyalty](Rewards-and-Loyalty) |
| `!skipsong` | **mod-only**, not auto-seeded | Skips whatever's currently playing (song, TTS line, or SFX) — add it yourself via the Actions/Commands page with a moderator-or-higher trigger, since every one-click starter command defaults to everyone-permission |
| `!alerts on` / `!alerts off` | **mod-only** | Mutes/unmutes the alert-box overlay's popups & FX on the fly, without disconnecting the overlay |
| `!permit <user>` | **mod-only** | Grants that viewer a one-time exemption from the link filter below |
| `!automod add\|remove\|list\|enable\|disable` | **mod-only** | Manages auto-moderation rules from chat — see [Auto-Moderation](Auto-Moderation) |

## Link filter

Not a `!command` — it fires on every chat message, seeded as its own
action named "Link filter (!permit enforcement)". Any message containing a
bare URL from a non-moderator gets deleted (where the platform supports it
— see below) and the poster gets a chat warning, unless they were just
`!permit`ted, which is consumed the moment they post one link. This is
deliberately narrow — just URL detection — separate from (and runs
alongside) the general auto-moderation rule engine (forbidden words, spam
detection) — see [Auto-Moderation](Auto-Moderation) for that.

## Caveats worth knowing

- **`!followage`/`!accountage`'s `@user` targeting is Twitch-only.**
  YouTube's `!accountage` only checks your own account — resolving someone
  else's channel ID from a typed username needs a much costlier YouTube
  `search.list` call, so it's intentionally not wired up.
- **`!followage` needs a Twitch reconnect on any account connected before
  this feature shipped.** It requires the `moderator:read:followers` scope;
  an account authorized before that scope existed won't have it until you
  reconnect via the Platforms page (see [Connecting Twitch](Connecting-Twitch)).
  Until then, `!followage` replies with a friendly "couldn't check right
  now" instead of silently doing nothing.
- **The link filter can only delete a message on platforms that expose a
  message ID and a delete API** — currently Twitch and YouTube. On TikTok
  (no public moderation API) the chat warning still fires, but the message
  itself can't be removed.
- **Mod-only commands need the poster to actually be recognized as a
  moderator by the connector**, not just a badge existing in the abstract —
  this is read straight off the chat event that carries the message (a
  Twitch chat badge or a YouTube `authorDetails.isChatModerator` flag), no
  extra API call.
