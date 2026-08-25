# AI Personas

The `ai` service (`packages/ai`) runs one or more Ollama/OpenAI-compatible
"personas" — configured on the dashboard's **Personas** page. Entirely
optional: with no `AI_BASE_URL` set, `ai` still starts (persona CRUD works)
and just skips chat/commentary/moderation-assist. See
[Environment Variables](Environment-Variables) for provider config.

## Persona fields

| Field | Notes |
|---|---|
| `systemPrompt` | The persona's character/instructions |
| `ollamaModel` | Model name to request (works for OpenAI-compatible endpoints too — set it to whatever model string your endpoint expects) |
| `voiceProfileId` | Optional — routes generated replies through TTS as that voice profile |
| `memoryScope` | `global` (one shared conversation), `per-user` (a bucket per viewer), or `session` (resets each stream) |
| `triggerConfig` | What makes this persona respond — see below |
| `cooldownMs` | Minimum gap between this persona's replies |
| `moodModifiers` | Optional prompt modifiers based on stream mood/state (`packages/ai/src/mood.ts`) |

## How a persona gets triggered

Three independent paths, all in `packages/ai/src/triggers.ts` /
`respond.ts`:

1. **Chat commands** (`commands.ts`) — a viewer directly addresses the
   persona (e.g. `!ask <persona> ...`).
2. **Commentary** (`commentary.ts`) — ambient/unprompted replies to stream
   events (follows, subs, chat activity) on its own cooldown, independent
   of direct addressing.
3. **`ollama.prompt` action step** (see
   [Action Steps Reference](Action-Steps-Reference)) — any action/trigger
   can send an arbitrary prompt to a persona and get the generated text
   back as the step's `output`, for use later in the same action chain.

## Memory

Memory is stored per `(personaId, scopeKey)` bucket, where `scopeKey`
depends on `memoryScope` (global → one fixed key, per-user → the viewer's
user id, session → the current stream session). Concurrent replies to the
same scope are serialized via a DB-level upsert + row lock
(`packages/ai/src/memory-scope.ts`) so two overlapping exchanges can't
silently drop one. Manage via:

- `GET /personas/:id/memory` — list all scope buckets for a persona
- `GET /personas/:id/memory/:scopeKey` — one bucket's history
- `DELETE /personas/:id/memory/:scopeKey` / `DELETE /personas/:id/memory` —
  clear one bucket / everything

## Moderation-assist

Off by default per persona — a dedicated checkbox on the Personas page
(backed by `triggerConfig.moderationAssist`, same underlying field a
hand-edited `triggerConfig` JSON could also set, just with a clearer UI on
top of it now). When enabled, `packages/ai/src/moderation.ts` runs that
persona's own system prompt as a moderation classifier against every chat
message and, if flagged, publishes a `moderation.flag` `StreamEvent` — it
doesn't take action itself. Acting on a flag (timeout/ban/delete) is a
normal dashboard-configured action with `mod.*` steps triggered off
`moderation.flag`, same as any other event — see
[Actions and Triggers](Actions-and-Triggers). Only enable this for a
persona whose system prompt is actually written as a moderation policy —
see [Auto-Moderation](Auto-Moderation) for the full picture, including the
separate rule-engine layer (forbidden words/spam) this pairs with.

## Testing a persona

`POST /personas/:id/test` sends a one-off prompt and returns the reply
without going through the normal trigger paths — used by the dashboard's
persona editor for a quick "does this system prompt work" check.
