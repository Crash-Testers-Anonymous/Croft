# Example: Custom Integration

A complete, minimal integration — a webhook receiver for a fictional
"AwesomeAlerts" donation service — built as an `IntegrationModule`, the
same interface every built-in (`kofi`, `patreon`, `streamelements`, ...)
implements.

There are two ways to get this running, and they use the **exact same
module code** — only where the file lives, and whether you touch this
repo, differs:

- **Path A: plugin (recommended for your own install)** — drop it in the
  `user-integrations/` volume, checksum it, restart the `integrations` service. No
  repo changes, survives every upgrade untouched. This is the path most
  streamers want.
- **Path B: vendor it in** — add it as a first-party file under
  `packages/integrations/src/integrations/` and list it in `MODULES`. Use
  this if you're contributing the integration back upstream so everyone
  gets it, not just your install.

Both are covered below. See [Plugins and SDK](../plugins-and-sdk.md) for the
background on why the plugin path exists and how it's checksum-verified.

## The real contract

The simplified `Integration` interface on the [Plugins and SDK](../plugins-and-sdk.md)
page is the conceptual shape; the actual one every integration — built-in
or plugin — implements is `IntegrationModule` (`packages/integrations/src/types.ts`):

```ts
export interface IntegrationDeps {
  db: Database;
  config: Record<string, unknown>;   // this integration's config row, secrets already decrypted;
                                     // the same object is updated in place when it changes
  publish: PublishEvent;             // (event) => Promise<void> — publishes a StreamEvent
  redis: Redis;                      // shared connection, e.g. for webhook dedupe
}

export interface RunningIntegration {
  name: string;
  enable(config): Promise<void>;     // the same object as deps.config
  disable(): Promise<void>;
  isConnected(): boolean;
  registerRoutes?(router: Router): void;                 // mounted under /integrations/<name>/
  handleCommand?(type: string, payload): Promise<ActionStepResult>; // for OutboundCommands
  lastError?(): string | null;       // why isConnected() is false, shown on the Dashboard
}

export interface IntegrationModule {
  name: string;                        // matches the DB row + route mount point
  configSchema?: Record<string, unknown>;   // returned by GET /integrations; informational
  commandTypes?: string[];             // OutboundCommand types this integration handles
  secretFields?: string[];             // config keys encrypted at rest
  create(deps: IntegrationDeps): RunningIntegration;
}
```

## 1. Write the module

The entry file, regardless of which path you take:

```ts
import { asyncHandler } from '@streamtool/shared';
import type { Router } from 'express';
import { syntheticUserId } from '../identity.js';
import type { IntegrationDeps, IntegrationModule, RunningIntegration } from '../types.js';
import { secretsMatch } from '../webhook-auth.js';
import { isDuplicateDelivery } from '../webhook-dedupe.js';

interface AwesomeAlertsConfig {
  webhookSecret?: string;
}

interface AwesomeAlertsPayload {
  id: string;                 // used for dedupe
  type: 'donation' | 'follow';
  from: string;
  amount?: string;
  currency?: string;
  message?: string;
}

function create(deps: IntegrationDeps): RunningIntegration {
  let connected = false;
  const config = deps.config as AwesomeAlertsConfig;

  return {
    name: 'awesomealerts',
    async enable() {
      connected = true;
    },
    async disable() {
      connected = false;
    },
    isConnected() {
      return connected;
    },
    registerRoutes(router: Router) {
      router.post(
        '/webhook',
        asyncHandler(async (req, res) => {
          // Header-based secret, not query/body — adjust to match whatever
          // scheme the real service you're integrating uses.
          const signature = req.header('x-awesomealerts-secret');
          if (!secretsMatch(signature, config.webhookSecret)) {
            res.status(401).json({ error: 'invalid signature' });
            return;
          }

          const payload = req.body as AwesomeAlertsPayload;
          if (await isDuplicateDelivery(deps.redis, 'awesomealerts', payload.id)) {
            res.status(200).json({ ok: true, duplicate: true });
            return;
          }

          await deps.publish({
            platform: 'awesomealerts',
            type: payload.type === 'donation' ? 'donation' : 'follow',
            source: {
              userId: syntheticUserId(payload.from),
              username: payload.from,
              displayName: payload.from,
            },
            data: {
              messageId: payload.id,
              amount: payload.amount ? Number(payload.amount) : undefined,
              currency: payload.currency,
              message: payload.message,
            },
            raw: payload,
          });

          res.status(200).json({ ok: true });
        }),
      );
    },
  };
}

export const awesomeAlertsModule: IntegrationModule = {
  name: 'awesomealerts',
  configSchema: {
    type: 'object',
    properties: { webhookSecret: { type: 'string' } },
    required: ['webhookSecret'],
  },
  secretFields: ['webhookSecret'],
  create,
};
```

Key points, all pulled from how the built-ins actually behave (verify
against current `kofi.ts`/`patreon.ts` — this file is the pattern, not a
frozen API):

- **Never trust the request without checking a secret** — every built-in
  webhook receiver verifies something (token, HMAC, or in Kick's case an
  RSA signature) before publishing anything. Use `secretsMatch()`
  (`packages/integrations/src/webhook-auth.ts`) for constant-time
  comparison, not `===`.
- **Dedupe deliveries** — webhook senders retry. `isDuplicateDelivery()`
  (`packages/integrations/src/webhook-dedupe.ts`) is a Redis `SET NX EX`
  keyed by whatever unique id the payload carries.
- **`publish()` is the only way this integration talks to the rest of the
  stack** — never call another service directly. See [Architecture](../architecture.md)
  for the full `StreamEvent` shape and why `raw` matters (kept for
  debugging, always stripped before reaching a browser).
- A webhook route stays mounted while the integration is disabled. Check
  `connected` in the handler if it shouldn't accept anything then.
- Webhook routes are mounted under `/integrations/<name>/`, and — per
  [REST API Reference](../rest-api.md) — are the one carve-out from the
  shared `SERVICE_TOKEN` middleware, since an external service can't attach
  your internal bearer token. Your own signature check *is* the auth here.

---

## Path A: ship it as a plugin (no repo changes)

This is the on-disk discovery path `packages/integrations/src/user-integrations.ts`
loads at startup — the same `discoverPlugins()`/checksum/`import()`
pipeline `core` uses for `action-step` plugins
([Example: Custom Plugin](custom-plugin.md)), just for `type:
"integration"` and loaded by the `integrations` service instead.

### A1. Compile the module to a plain JS entry file

Entry files are `import()`ed at runtime — no bundler required if you write
it directly as an ES module with a default export, or compile your own
TypeScript first. (`module.exports` in a `.js` file fails to load: the image's
root `package.json` has `"type": "module"`.)

`user-integrations/awesomealerts/index.js`:

```js
import { createHash, timingSafeEqual } from 'node:crypto';

function secretsMatch(provided, expected) {
  if (!provided || !expected) return false;
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

// A stable id for a sender who only has a display name.
const anonId = (name) =>
  `anon:${createHash('sha256').update(name).digest('hex').slice(0, 16)}`;

export default {
  name: 'awesomealerts',
  configSchema: {
    type: 'object',
    properties: { webhookSecret: { type: 'string' } },
    required: ['webhookSecret'],
  },
  secretFields: ['webhookSecret'],
  create(deps) {
    let connected = false;
    const config = deps.config;
    return {
      name: 'awesomealerts',
      async enable() {
        connected = true;
      },
      async disable() {
        connected = false;
      },
      isConnected() {
        return connected;
      },
      registerRoutes(router) {
        router.post('/webhook', async (req, res, next) => {
          try {
            const signature = req.header('x-awesomealerts-secret');
            if (!secretsMatch(signature, config.webhookSecret)) {
              res.status(401).json({ error: 'invalid signature' });
              return;
            }
            const payload = req.body;
            // Senders retry: handle each delivery id once in 24 hours.
            const seen = `integrations:awesomealerts:seen:${payload.id}`;
            if (!(await deps.redis.set(seen, '1', 'EX', 86400, 'NX'))) {
              res.status(200).json({ ok: true, duplicate: true });
              return;
            }
            await deps.publish({
              platform: 'awesomealerts',
              type: payload.type === 'donation' ? 'donation' : 'follow',
              source: { userId: anonId(payload.from), username: payload.from, displayName: payload.from },
              data: {
                messageId: payload.id,
                amount: payload.amount ? Number(payload.amount) : undefined,
                currency: payload.currency,
                message: payload.message,
              },
              raw: payload,
            });
            res.status(200).json({ ok: true });
          } catch (err) {
            next(err); // an unhandled rejection would stop the whole service
          }
        });
      },
    };
  },
};
```

(This is the same shape as the TypeScript version in step 1, minus imports
from this repo's own internal modules — a plugin can't `import` from
`packages/integrations/src/*` since it isn't part of the workspace build;
reimplement small helpers like `secretsMatch` inline, or depend on your own
npm packages from the plugin's own `package.json` if you set one up. A
`package.json` of its own needs `"type": "module"` too.)

### A2. Write the manifest

`user-integrations/awesomealerts/manifest.json`:

```json
{
  "name": "awesomealerts",
  "type": "integration",
  "version": "1.0.0",
  "entry": "index.js",
  "configSchema": {
    "type": "object",
    "properties": { "webhookSecret": { "type": "string" } },
    "required": ["webhookSecret"]
  },
  "checksum": "<fill in — see step A3>"
}
```

Required fields: `name`, `type`, `version`, `entry` — `entry` is resolved
relative to this manifest's own directory and can't escape it (no `../`).
`checksum` is required for any `integration` (or `action-step`) plugin —
omit it and `loadUserIntegrations()` refuses to load the entry (logged,
not fatal to any other plugin).

### A3. Compute and fill in the checksum

Same mechanism as an `action-step` plugin — sha256 hex digest of the entry
file's bytes, tamper/corruption detection, explicitly **not** a security
sandbox (see `docs/develop/plugin-files.md`: a loaded plugin runs with full,
unsandboxed Node privilege inside the `integrations` process — only load
plugins you wrote or trust).

```bash
npx tsx packages/core/scripts/checksum-plugin.ts user-integrations/awesomealerts/index.js
# or, without the repo's tsx setup:
sha256sum user-integrations/awesomealerts/index.js
```

Paste the resulting hex string into `manifest.json`'s `checksum` field.
**Recompute and update it every time you edit `index.js`** — a stale
checksum after an edit is refused, not warned-and-loaded.

### A4. Deploy

- **Docker Compose**: `./user-integrations` is mounted into the
  `integrations` service (not `./plugins`, that one is `core`'s). Drop
  `user-integrations/awesomealerts/` in there and restart it
  (`docker compose restart integrations`).
- **Kubernetes/Helm**: the chart's `user-integrations` PVC is mounted at
  `/repo/user-integrations` inside the `integrations` pod — copy your plugin
  directory onto that volume and restart the `integrations` deployment.
- Override the scan directory with `USER_INTEGRATIONS_DIR` if you're not using
  the default mount path (`<cwd>/user-integrations`).

### A5. Verify it loaded

- The `integrations` service's startup logs should show `loaded user
  integration` with `integrationName: "awesomealerts"`. A checksum
  mismatch/missing logs `REFUSING to load user integration
  "awesomealerts"` instead — check that first if it's not showing up.
- `GET /integrations` (behind `SERVICE_TOKEN`) should list `awesomealerts`
  alongside every built-in.
- The Dashboard's Integrations page does not show it: that page only has cards
  for the built-ins. Configure it through the REST API, see step 3.
- **Name collisions are refused, not silently shadowed.** If your plugin's
  `name` matches a built-in or another loaded plugin, it's skipped with a
  loud startup error rather than replacing (or being replaced by) the
  existing one.

Then configure and test exactly as described below (step 3 of the shared
walkthrough).

---

## Path B: vendor it in (contribute it as a built-in)

Use this if you want the integration to ship with the project for every
install, not just yours — it becomes a genuine first-party built-in,
reviewed and merged like any other PR.

### B1. Add the file

`packages/integrations/src/integrations/awesomealerts.ts` — the exact
TypeScript module from step 1 above.

### B2. Register it

In `packages/integrations/src/integrations/index.ts`:

```ts
import { awesomeAlertsModule } from './awesomealerts.js';

export const MODULES: IntegrationModule[] = [
  // ...existing entries...
  awesomeAlertsModule,
];
```

`packages/integrations/src/registry.ts`'s `loadIntegrations()` merges
`MODULES` with anything found by `loadUserIntegrations()` (Path A above)
and iterates the combined list generically — decrypts config per
`secretFields`, calls `create()`, then `enable()` if the Dashboard has it
toggled on. A built-in always wins a name collision against a same-named
plugin.

Two more places have to know the name:

- `packages/shared/src/types.ts`: add `'awesomealerts'` to the `Platform` type,
  or the module doesn't compile.
- `packages/dashboard/lib/integrations-schema.ts`: add an entry to
  `INTEGRATION_TYPES`, which gives it a card on the Integrations page:

```ts
{
  name: 'awesomealerts',
  label: 'AwesomeAlerts',
  fields: [{ key: 'webhookSecret', label: 'Webhook Secret', type: 'password', secret: true }],
},
```

---

## 3. Configure and test (either path)

1. Restart the `integrations` service so the new module is registered
   (already covered in A4 for the plugin path).
2. Set a `webhookSecret` and switch it on. Vendored in: on its card on the
   Dashboard's Integrations page. As a plugin: through the REST API (the
   secret is encrypted before it is saved because it is in `secretFields`).
   It is applied within about 15 seconds:

   ```bash
   curl -X PUT http://localhost:4004/integrations/awesomealerts/config \
     -H "authorization: Bearer $SERVICE_TOKEN" \
     -H 'content-type: application/json' \
     -d '{"enabled":true,"config":{"webhookSecret":"<your webhookSecret>"}}'
   ```

3. Point the fictional AwesomeAlerts service's webhook URL at
   `<integrations origin>/integrations/awesomealerts/webhook`.
4. Fire a test delivery (or `curl`):

   ```bash
   curl -X POST http://localhost:4004/integrations/awesomealerts/webhook \
     -H 'content-type: application/json' \
     -H 'x-awesomealerts-secret: <your webhookSecret>' \
     -d '{"id":"evt_1","type":"donation","from":"someviewer","amount":"5.00","currency":"USD"}'
   ```

5. Confirm the event landed — either watch `core`'s logs (it subscribes to
   every published `StreamEvent`), or connect to `core`'s WebSocket and
   subscribe to `{"awesomealerts": ["*"]}` (see
   [Example: Custom WebSocket App](websocket-app.md)).

## Handling outbound commands (optional)

If your integration should react to something `core` triggers (like `obs`
reacting to `obs.command`), add `commandTypes` and `handleCommand`:

```ts
export const awesomeAlertsModule: IntegrationModule = {
  name: 'awesomealerts',
  commandTypes: ['awesomealerts.trigger'],
  // ...
  create(deps) {
    return {
      // ...enable/disable/isConnected/registerRoutes...
      async handleCommand(type, payload) {
        if (type !== 'awesomealerts.trigger') return { ok: false, error: 'unhandled' };
        // call the third-party service's API here
        return { ok: true };
      },
    };
  },
};
```

`packages/integrations/src/commands.ts` routes an `OutboundCommand` by
matching its `type` against every loaded module's `commandTypes` — built-in
or plugin, no per-integration wiring needed there either. Don't use a type a
built-in already handles: the module loaded last gets it.

`core` only sends the types it has an action step for. For a new one, add it to
`DISPATCH_STEPS` in `packages/core/src/plugins/dispatch.ts` with
`target: 'integrations'`. That is a change to this repo, so a plugin on its own
can't add one.
