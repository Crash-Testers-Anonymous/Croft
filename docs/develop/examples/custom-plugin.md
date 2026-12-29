# Example: Custom Plugin (Action Step)

A complete, no-repo-code-changes action-step plugin — dropped into the
`plugins/` volume, discovered and loaded by `core` at boot. This is the
path described in [Plugins and SDK](../plugins-and-sdk.md) for `type:
"action-step"` plugins specifically. `type: "integration"` plugins use the
same discovery mechanism but are loaded by the `integrations` service
instead of `core` — see [Example: Custom Integration](custom-integration.md)
if you're building one of those (`platform`/`feature` are still recorded
but inert — see [Plugins and SDK](../plugins-and-sdk.md) for why).

There's no shipped template directory in the repo — this walkthrough is
built from the loader itself (`packages/core/src/plugins/discovery.ts`) and
`docs/develop/plugin-files.md`, which explains the checksum step.

## What we're building

A `dice.roll` action step: rolls an `NdM` dice expression (e.g. `2d6`) and
publishes the result as an event. Once loaded, it shows up in `GET /action-steps`
and the Dashboard's Actions editor exactly like a built-in step — nothing
distinguishes it as third-party at that point.

## 1. Write the entry file

Plugin entries are `import()`ed at runtime as plain JS — no build step
required if you write it directly in JS, or compile your own TS first. Write
an ES module with a default export: the `core` image's root `package.json` has
`"type": "module"`, so a `.js` file with `module.exports` fails to load:

`plugins/dice-roll/index.js`:

```js
function rollDice(expr) {
  const match = /^(\d+)d(\d+)$/i.exec(expr.trim());
  if (!match) return null;
  const [, countStr, sidesStr] = match;
  const count = Math.min(Number(countStr), 100); // guard against absurd input
  const sides = Number(sidesStr);
  let total = 0;
  const rolls = [];
  for (let i = 0; i < count; i++) {
    const roll = 1 + Math.floor(Math.random() * sides);
    rolls.push(roll);
    total += roll;
  }
  return { total, rolls };
}

export default {
  type: 'dice.roll',
  schema: {
    type: 'object',
    properties: {
      expression: { type: 'string', description: 'e.g. "2d6"', default: '1d20' },
    },
    required: ['expression'],
  },
  async execute(context, params) {
    const result = rollDice(params.expression ?? '1d20');
    if (!result) {
      return { ok: false, error: `invalid dice expression: "${params.expression}"` };
    }
    context.log(`rolled ${params.expression}: [${result.rolls.join(', ')}] = ${result.total}`);
    await context.emit({
      platform: 'internal',
      type: 'internal.dice-roll',
      source: { userId: 'system', username: 'system', displayName: 'system' },
      data: result,
    });
    return { ok: true, output: result };
  },
};
```

This matches the `ActionStep` interface from
[Plugins and SDK](../plugins-and-sdk.md) exactly: `type`, `schema` (JSON Schema
for `params`; it documents them, `core` doesn't check against it), and
`execute(context, params)` returning `{ ok, error?, output? }`. `context`
gives you `event` (the triggering `StreamEvent`), `getVariable`/
`setVariable` (global or per-user), `emit` (publish a new `StreamEvent`,
same as a connector/integration would), and `log`.

`context` has no call to post to chat. The built-in `chat.send` does it by
publishing an `OutboundCommand` on the Redis channel `streamtool:commands`
(`sendChatMessage` in `packages/core/src/plugins/builtin/shared.ts`); a plugin
that needs chat has to open its own Redis connection and do the same.

## 2. Write the manifest

`plugins/dice-roll/manifest.json`:

```json
{
  "name": "dice.roll",
  "type": "action-step",
  "version": "1.0.0",
  "entry": "index.js",
  "checksum": "<fill in — see step 3>"
}
```

Required fields: `name`, `type`, `version`, `entry`. `name` is what an action
uses as its `stepType`, so give it the same value as `type` in the entry file;
the folder can have any name. `entry` is resolved
relative to this manifest's own directory and can't escape it (no `../`).
`checksum` is required for any `action-step` plugin — omit it and
`loadPlugins()` refuses to load the entry (logged, not fatal to other
plugins, but *this* one silently won't work).

## 3. Compute and fill in the checksum

The checksum is a plain sha256 hex digest of the entry file's bytes —
tamper/corruption detection, explicitly **not** a security sandbox (see
`docs/develop/plugin-files.md`: a loaded plugin still runs with full, unsandboxed Node
privilege inside `core`'s process — only load plugins you wrote or trust).

```bash
npx tsx packages/core/scripts/checksum-plugin.ts plugins/dice-roll/index.js
# or, without the repo's tsx setup:
sha256sum plugins/dice-roll/index.js
```

Paste the resulting hex string into `manifest.json`'s `checksum` field.
**Recompute and update it every time you edit `index.js`** — a stale
checksum after an edit is treated identically to tampering: refused, not
warned-and-loaded.

## 4. Deploy

- **Docker Compose**: the `plugins/` directory at the repo root is already
  mounted into `core`. Drop `plugins/dice-roll/` in there and restart
  `core` (`docker compose restart core`).
- **Kubernetes/Helm**: the chart provisions a `plugins-pvc` mounted at
  `/repo/plugins` inside the `core` pod — copy your plugin directory onto
  that volume (`kubectl cp`, an init job, or whatever your cluster's
  storage class supports) and restart the `core` deployment.
- Override the scan directory with `PLUGINS_DIR` if you're not using the
  default mount path (`<cwd>/plugins`).

## 5. Verify it loaded

- `core`'s startup logs should show `loaded action-step plugin` with
  `pluginName: "dice.roll"`. A checksum mismatch/missing logs
  `REFUSING to load "dice.roll"` instead — check that first if it's not
  showing up.
- `GET /action-steps` (see [REST API Reference](../rest-api.md)) should
  include the `dice.roll` manifest.
- The Dashboard's Actions editor should list `dice.roll` under "available
  types" when editing an action. Add it to the steps there as
  `{ "stepType": "dice.roll", "params": { "expression": "2d6" } }`.
- The Dashboard's Plugins page (`/plugins`) is read-only status — it shows
  what's in `GET /action-steps` today, not a toggle. To disable the
  plugin, remove its folder from the volume (or flip its `enabled` column
  directly in the `plugins` Postgres table) and restart `core` — there's
  no hot reload or live unregister yet.

## Gotchas

- **Restart required for everything** — new plugin, edited plugin, or
  toggled `enabled` state, all need a `core` restart to take effect.
- **One bad plugin doesn't block the others** — a missing checksum, bad
  JSON, or an entry that throws on import is logged and skipped; the rest
  of `core`'s boot (and every other plugin) proceeds normally.
- **`action-step` and `integration` are loadable; `platform`/`feature`
  aren't yet.** A `manifest.json` with `type: "platform"`/`"feature"` gets
  recorded into the `plugins` table (so it's in `GET /plugins`) but never activated
  — see [Plugins and SDK](../plugins-and-sdk.md) for why. `type: "integration"`
  *is* loadable — same discovery mechanism, but by the `integrations`
  service, not `core` — see [Example: Custom Integration](custom-integration.md).
