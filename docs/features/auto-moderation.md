# Auto-Moderation

Two separate, independently-configurable moderation layers on top of the
bare-URL [link filter](chat-commands.md#link-filter) (which is on from
the start) — both off unless you turn them on, and both can run at the same
time as each other and as the link filter.

## Rule engine

Dashboard → **Auto-Moderation** page, or `!automod` in chat (mod-only —
see [Built-in Chat Commands](chat-commands.md)). Every enabled rule
is checked against every chat message from anyone below that rule's own
exemption level — moderators and the broadcaster are always exempt,
regardless of what a rule's exemption level is set to.

Seven rule types (one table, `automod_rules`, covers all of them — see
`packages/db/src/schema.ts`), modeled on SogeBot's and StreamElements'
established defaults:

| Type | Match condition | Usual value |
|---|---|---|
| `word` | Case-insensitive substring match against a configured word/phrase | — |
| `symbol_spam` | Non-alphanumeric character fraction ≥ threshold | 0.5, min. length 15 |
| `caps_spam` | Uppercase fraction of the letters ≥ threshold | 0.5, min. length 15 |
| `longmessage` | Message longer than the configured character count | 300 chars |
| `repeated_chars` | Any single character (letter, digit, or symbol) repeats N+ times in a row | 10 in a row, min. length 15 |
| `color_spam` | A raw mIRC color-control byte (`\u0003`) appears in the message, or the same symbol five or more times in a row | 0.5 (any value works the same) |
| `emote_spam` | More than N Twitch emote references in one message (Twitch-only real data; other platforms fall back to counting capitalized words, which is rough) | 15 |

Fractions are entered as a number from 0 to 1 (`0.5` is half). Fill in the
threshold, and the minimum length where it applies: the dashboard refuses a
rule with an empty one.

Rule types with a "min. length" trip condition are skipped entirely for
messages shorter than that — a 3-character `"!!!"` shouldn't trip
`symbol_spam` just because it's 100% punctuation.

Each rule has its own **action**:

- `warn` — chat reply only, no moderation action taken, no warning-count
  logic (see below) — a `warn`-action rule's only behavior IS the warning.
- `delete` — deletes the message (where the platform supports it — Twitch
  and YouTube; on Kick only the chat reply arrives, on TikTok nothing does)
- `timeout` — delete + a configurable-duration timeout (`mod.timeout`, 600
  seconds unless you set it on the dashboard; same platforms)

Rules are evaluated in creation-order; the **first** rule a message trips
is the one whose action fires — a message isn't evaluated against every
rule after the first match.

### Warnings before real action

`delete`/`timeout` rules don't act on a first offense. Warnings come first, up
to a configurable count (Settings page, `automodWarningsAllowed`, default 3,
1-hour decay window per user in Redis) — a violation while
under the threshold gets a `"warning N/M"` chat reply instead of the real
action; once at/over the threshold, the real delete/timeout fires and
that user's warning count resets to 0. With the default of 3, the first two
violations get a warning and the third one gets the action.

### Managing rules from chat

```
!automod add <name> <word|symbol_spam|color_spam|caps_spam|longmessage|repeated_chars|emote_spam> <value> [warn|delete|timeout]
!automod remove <name>
!automod list
!automod enable <name>
!automod disable <name>
```

`<value>` is a plain string/number for most rule types, except
`caps_spam`/`repeated_chars`, which take a comma-separated
`<minLength>,<threshold>` pair — e.g. `!automod add no-caps caps_spam 15,0.5
timeout` or `!automod add no-spam repeated_chars 15,10 delete`. For
`caps_spam` the threshold is a share from 0 to 1. `!automod
add` without an explicit action defaults to `warn`. A `word` rule from chat
takes a single word; add phrases on the dashboard.

### REST (core service)

Rule management is dashboard-owned (direct Drizzle writes to
`automod_rules`, not a `core` HTTP endpoint) — see
[REST API Reference](../develop/rest-api.md) if that ever changes.

## AI-assisted moderation

AI Personas page (needs an AI provider, see [AI Personas](ai-personas.md)) — a
per-persona toggle, **off by default** (`triggerConfig.moderationAssist`).
When enabled, every chat message is run through that persona's own system
prompt as a moderation classifier; if the model flags a message, a
`moderation.flag` StreamEvent fires carrying the model's suggested action
(`none`/`delete`/`timeout`/`ban`) and its stated reasoning.

**This service never acts on its own suggestion.** Build an Action
triggered on `moderation.flag` (see [Actions and Triggers](actions-and-triggers.md))
with whatever `mod.*` action steps you want — `mod.delete_message`,
`mod.timeout`, `mod.ban` — to decide what actually happens with a flag, or
build nothing at all and just review flags manually (they're still
recorded in the event log if event logging is enabled — see
[Operational Runbooks](../operate/runbooks.md)). Only enable this toggle for
a persona whose system prompt is genuinely written as a moderation policy
— a generic chat-bot persona given this toggle will produce nonsense
verdicts, since the same system prompt drives both its normal chat replies
and its moderation judgment.

## Remove a viewer from everything

For spam that got through: **Remove everywhere**, next to each entry of the recent activity on the Overview
page and on the Chat Log page (owner, editor or mod). It takes that viewer off:

- all overlays: chat, alerts (also the one on screen), the event list, labels, captions, the highlight;
- speech and song requests, waiting or playing;
- the viewer queue, the open raffle and the Q&A list;
- the credits, the recent activity and the chat log.

What they send later stays off the alerts and those lists too. It does not ban them on the platform, and
their support still counts for goals.

To undo it, use **Hidden viewers** at the bottom of the Avatars page. Places in a queue or raffle do not come
back. A message a moderator deletes on Twitch or YouTube disappears from the overlays by itself.

## What's deliberately NOT covered

- **Per-rule word lists imported from a third-party blocklist** — every
  rule is authored one at a time (dashboard or `!automod add`), there's no
  bulk-import mechanism.
- **Evasion-specific heuristics beyond the AI layer** (leetspeak
  normalization, homoglyph detection, etc.) — the rule engine's `word` type
  is a literal substring match; catching deliberately-obfuscated variants
  of a forbidden word is what the AI-assisted layer is for, not something
  the rule engine itself attempts.
