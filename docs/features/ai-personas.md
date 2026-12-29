# AI Personas

The `ai` service (`packages/ai`) runs one or more Ollama/OpenAI-compatible
"personas" — configured on the dashboard's **AI Personas** page. Entirely
optional: with no `AI_BASE_URL` (or `OLLAMA_URL`) set, `ai` still starts
(persona CRUD works) and just skips chat/commentary/moderation-assist. See
[Environment Variables](../install/environment-variables.md) for provider config.

## Persona fields

| Field | Notes |
|---|---|
| `systemPrompt` | The persona's character/instructions |
| `ollamaModel` | Model name to request (works for OpenAI-compatible endpoints too — set it to whatever model string your endpoint expects) |
| `voiceProfileId` | Has to be set before `speak` (below) does anything. The dashboard has no field for it, and TTS speaks with its default voice whatever the value |
| `memoryScope` | `global` (one shared conversation), `per-user` (a bucket per viewer), or `session` (the default; resets when the `ai` service restarts, not when a stream starts) |
| `triggerConfig` | What makes this persona respond — see below |
| `cooldownMs` | Minimum gap between this persona's replies, commentary included |
| `moodModifiers` | Optional: per event type, a change for a while (`packages/ai/src/mood.ts`), e.g. `{"raid": {"durationMs": 300000, "systemPromptAppend": "You are very excited."}}`. `modelOverride` switches the model |

### `triggerConfig`

A JSON object. Everything is off unless it is in there:

| Key | What it does |
|---|---|
| `commands` | Command names without `!` that this persona answers, e.g. `["gpt"]` |
| `chatMention` | `true`: answers chat messages that contain its name or a trigger word |
| `triggerWords` | Extra words that count as a mention |
| `fullChatMode` | `true`: answers every chat message, limited by `cooldownMs` |
| `eventCommentary` | Event types to comment on, e.g. `["raid", "subscribe"]`, or `"all"` |
| `platforms` | Only react to these platforms |
| `respondInChat` | `true`: posts the text in the chat it came from (not possible on TikTok) |
| `speak` | `true`: sends the text to TTS; needs `voiceProfileId` |
| `moderationAssist` | See below; set by its own checkbox |

Without `respondInChat` or `speak` a persona generates text that goes nowhere.

## How a persona gets triggered

Three independent paths:

1. **Chat** (`triggers.ts`, `respond.ts`) — a viewer uses one of the persona's
   commands (e.g. `!gpt how are you`) or mentions it, or full chat mode is on.
   The command does not have to exist as an action. If it does, both run; note
   that `!ask` belongs to the Q&A list.
2. **Commentary** (`commentary.ts`) — a short unprompted reaction to stream
   events other than chat (follows, subs, raids), without memory. It shares the
   persona's cooldown with chat replies.
3. **`ollama.prompt` action step** (`commands.ts`, see
   [Action Steps Reference](action-steps.md)) — any action/trigger
   can send an arbitrary prompt to a persona. The generated text goes back to
   `core` as an `ollama.response` command that nothing uses yet: it does not
   reach the action, chat or TTS.

## Memory

Memory is stored per `(personaId, scopeKey)` bucket, where `scopeKey` depends
on `memoryScope` (global → one fixed key, per-user → the viewer's user id,
session → one key for as long as the `ai` service runs). Concurrent replies to
the same scope are serialized via a DB-level upsert + row lock
(`packages/ai/src/repo.ts`) so two overlapping exchanges can't
silently drop one. Manage via:

- `GET /personas/:id/memory` — list all scope buckets for a persona
- `GET /personas/:id/memory/:scopeKey` — one bucket's history
- `DELETE /personas/:id/memory/:scopeKey` / `DELETE /personas/:id/memory` —
  clear one bucket / everything

## Moderation-assist

Off by default per persona — a dedicated checkbox on the AI Personas page
(backed by `triggerConfig.moderationAssist`, same underlying field a
hand-edited `triggerConfig` JSON has; on saving, the checkbox wins). When
enabled, `packages/ai/src/moderation.ts` runs that persona's own system prompt
as a moderation classifier against every chat message and, if flagged,
publishes a `moderation.flag` `StreamEvent` — it doesn't take action itself.
Acting on a flag (timeout/ban/delete) is a normal dashboard-configured action
with `mod.*` steps triggered off `moderation.flag`, same as any other event —
see [Actions and Triggers](actions-and-triggers.md). Only enable this for a
persona whose system prompt is actually written as a moderation policy — see
[Auto-Moderation](auto-moderation.md) for the full picture, including the
separate rule-engine layer (forbidden words/spam) this pairs with.

## Testing a persona

`POST /personas/:id/test` sends a one-off prompt and returns the reply
without going through the normal trigger paths, for a quick "does this system
prompt work" check. The dashboard has no button for it.
