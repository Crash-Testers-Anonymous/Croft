# Actions and Triggers

This is the engine behind everything the bot *does* — the Dashboard's
Actions page (`/actions`) is a UI over this. All of it runs in `core`
(`packages/core/src/executor.ts`, `conditions.ts`).

## The pipeline

```
StreamEvent (from Redis streamtool:events)
  → trigger matching: condition tree + cooldown check
    → action's ordered action steps, run sequentially
```

1. Every published `StreamEvent` (see [Architecture](../develop/architecture.md)) is
   checked against every enabled trigger's condition tree.
2. A matching trigger whose cooldown hasn't been hit runs its action's
   steps in order, stopping early if a step fails or a `conditional` step
   does not match.
3. Steps can also run outside event-matching: by id (the dashboard's test-fire
   button, `core`'s WS `DoAction` request), on a schedule (timer triggers), or
   chained from another step (`action.run`, or a redemption-store item linked
   to an action) — up to a depth of 5 to stop self-referential chains from
   recursing forever.

## Triggers

A trigger (`triggers` table) has:

- **`triggerType`**: `event` (fires on a matching `StreamEvent`) or `timer`
  (fires on an interval or a cron expression — see `scheduledTriggers` /
  `packages/core/src/scheduler.ts`). A cron expression is in UTC, unless it
  starts with a time zone: `CRON_TZ=America/Los_Angeles 0 20 * * 5` is Friday
  at 20:00 there, in summer and winter. A time that passed while `core` was
  down is skipped.
- **`conditionTree`**: a nested AND/OR tree of clauses, evaluated against
  the incoming event. Lets you express e.g. *"(platform=twitch AND
  user_level>=subscriber) OR bits>=500"*, not just a flat AND-list.
- **`cooldownMs`** / **`cooldownScope`**: `global` (one shared cooldown) or
  `per-user` (independent per triggering user), enforced via a Redis-backed
  atomic acquire (`tryAcquireCooldown`) so concurrent events can't both slip
  through.

To react to one Twitch channel-point reward, use an `eventType` clause for `redeem` together with a
`keyword` or `regex` clause on the field `rewardTitle`.

`chat.first_message` fires for a viewer's first message of the stream, next to
the normal chat event. Only a trigger that names that event type matches it.

### The Commands page

`/commands` is a table view over every simple chat-command trigger
(one row per command: command name, description, enabled toggle,
platforms, cooldown, permission level, and a link to the backing Action for
anything needing the full condition-tree editor). Cooldown/permission/
platform are editable inline via an expandable row — matches the same
`<details>`-expand pattern the AI Personas page uses. This page only
handles the common "one action, one `chat.command` trigger" shape;
multi-pattern/regex/unnamed triggers still need the Actions page's full
editor.

## Timers

A `timer`-type trigger isn't a separate system — it's the same
`triggers`/`scheduledTriggers` mechanism above, set with `triggerType:
'timer'` and an `intervalMs` instead of a condition tree.
Create/edit one the normal way, from that Action's own edit page.

The Dashboard's **Timers** page (`/timers`) lists every timer-triggered
Action across the whole install in one place (schedule, last run time,
enabled toggle). Two more things are set there:

- **New rotating message** creates a timer that posts the next message of a
  list each time, to Twitch, YouTube and Kick.
- **Waits for**: a timer can wait until the stream is live and until a number
  of chat lines have passed. Timers that wait post one at a time, at least a
  minute apart.

### Condition clause kinds

```ts
type ConditionClause =
  | { kind: 'eventType'; values: EventType[] }
  | { kind: 'platform'; values: Platform[] }
  | { kind: 'keyword'; pattern: string; field?: string }
  | { kind: 'regex'; pattern: string; flags?: string; field?: string }
  | { kind: 'userLevel'; min: UserLevel }
  | { kind: 'variable'; key: string; scope: 'global' | 'user'; op: '=' | '!=' | '>' | '>=' | '<' | '<='; value: unknown };
```

`keyword` matches anywhere in the text and ignores case; on the field
`command` it has to be the whole command name. Without `field`, `keyword` and
`regex` look at the message text.

`userLevel` ranks `everyone < follower < subscriber < vip < moderator <
broadcaster` — `min` matches that level or above. Twitch and YouTube chat say
who is a subscriber (member), moderator or the broadcaster, and Twitch who is
a VIP. No platform says who follows, so `follower` works like `subscriber`.
Kick and TikTok chat carry no level: everyone there counts as `everyone`.
`regex` clauses are checked against a catastrophic-backtracking blocklist
before being saved (`findDangerousRegexPatterns` in `conditions.ts`) and
capped at 300 input chars at eval time — a malicious/broken pattern can't hang
the event loop.

## Actions and action steps

An **action** (`actions` table) is just a name + an ordered list of
**action steps** (`actionSteps` table, each with a `stepType` and a
`params` JSON blob). Steps run through the same plugin registry described
in [Plugins and SDK](../develop/plugins-and-sdk.md) — see
[Action Steps Reference](action-steps.md) for the full built-in list
(chat messages, variable get/set, HTTP requests, moderation actions, TTS,
overlay pushes, sandboxed custom code, and more).

An action doesn't need a trigger to exist — it can be test-fired from the
dashboard, invoked by id over the WS API, or reached only as the target of
a redemption-store item, a prize wheel entry or an `action.run` step.

### Queues and run history

Give actions the same **queue** name on their edit page and they run one at a
time, so alerts don't talk over each other. A queue holds at most 100 waiting
runs, and a run that waited longer than 10 minutes is dropped.

The **Run History** page (`/history`, owner and editor) shows what ran and
whether it worked, for 7 days unless you change that on the page. One run
executes at most 500 steps.

## Variables

Two scopes, `global` and `user` (per-`userId`), read/written by the
`variable.get`/`variable.set` action steps and referenced by condition
clauses. Backing store: `packages/core/src/repo.ts`, surfaced on the
dashboard's Variables page and via `core`'s REST API (see
[REST API Reference](../develop/rest-api.md)).
