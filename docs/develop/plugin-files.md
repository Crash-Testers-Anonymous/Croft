# Plugins and SDK

See the root [README](../../README.md#plugins) for how discovery/loading works
day-to-day. This doc covers plugin trust: what verification exists, what it
does and doesn't protect against, and how to compute the value you need to
set.

## Two directories, one trust model

There are **two separate on-disk extension points**, each its own bind
mount (Compose) / PVC (Helm), scanned by a different service, never
sharing a directory:

| Directory | Loaded by | Plugin `type` | What goes here |
|---|---|---|---|
| `plugins/` | `core` | `action-step` | Small scripted action steps — see `packages/core/src/plugins/discovery.ts` |
| `user-integrations/` | `integrations` | `integration` | Whole external-service connectors (config schema, webhook routes, connection lifecycle) — see `packages/integrations/src/user-integrations.ts` |

They're kept apart deliberately: an action-step plugin and an integration
module are different enough kinds of extension — one is a step in an
Actions chain, the other is a standing connection to an external service —
that mixing their manifests into one directory would read as confusing
rather than convenient. Both use the **exact same trust model and
verification code** underneath (`packages/shared/src/plugin-loader.ts`'s
`discoverPlugins()`/`verifyEntryChecksum()`/`importPluginEntry()`), just
pointed at different directories with a `type` filter.

## Plugin trust and verification

An entry dropped into either directory with a valid `manifest.json` and an
`entry` file gets loaded and executed with **full, unsandboxed Node
privilege** the next time its owning service starts — same process, same
permissions, no isolation. There is currently no signing, no allowlist, and
no sandbox around plugin code. This checksum check is a narrow, cheap
stopgap against one specific risk: **silent tampering or substitution** of
an entry file after an operator has already decided to trust its exact
content. It does **not** make an untrusted plugin safe to run — only
verified reproduction of a file you already chose to trust.

### How it works

Every plugin manifest that gets loaded as executable code — `type:
"action-step"` (loaded by `core` from `plugins/`, see
`packages/core/src/plugins/discovery.ts`'s `LOADABLE_TYPES`) and `type:
"integration"` (loaded by the `integrations` service from
`user-integrations/`, see `packages/integrations/src/user-integrations.ts`)
— must declare a `checksum` field: the SHA-256 hex digest of the `entry`
file's contents.

- **Missing checksum → refused.** A manifest with no `checksum` field is not
  loaded. There are zero real third-party plugins shipping today (both
  volumes are empty by default — see `plugins/.gitkeep` and
  `user-integrations/.gitkeep`), so requiring this from day one costs
  nothing and closes the "silently trust anything dropped in the folder"
  gap the check exists to close.
- **Mismatch → refused.** If the computed digest doesn't match the declared
  one, the plugin is not loaded — the file changed since the checksum was
  set, whether by an honest edit that forgot to update the manifest or by
  tampering.
- **One bad plugin doesn't block the others.** A rejected plugin is logged
  loudly and skipped; every other valid entry in the same directory still
  loads normally, and its owning service still starts.
- **First-party built-ins are unaffected.** Built-in action steps
  (`packages/core/src/plugins/builtin.ts`) and built-in integrations
  (`packages/integrations/src/integrations/index.ts`'s `MODULES`) both
  register directly in code and never go through `discoverPlugins()` at
  all — they're a separate, in-repo, trusted-by-definition path, not a
  directory scan of untrusted input. This checksum requirement only
  applies to entries discovered from `plugins/` or `user-integrations/`.

### Computing a plugin's checksum

Before installing a third-party plugin or integration, compute the
checksum of its `entry` file and put it in the manifest:

```bash
# Node one-liner (no dependencies)
node -e "console.log(require('crypto').createHash('sha256').update(require('fs').readFileSync('plugins/my-plugin/index.js')).digest('hex'))"

# or, on most Unix systems
sha256sum plugins/my-plugin/index.js
```

(Substitute `user-integrations/my-thing/index.js` for an `integration` entry
— the mechanism is identical, only the directory differs.)

or use the small operator helper script in this repo:

```bash
npx tsx packages/core/scripts/checksum-plugin.ts plugins/my-plugin/index.js
```

Paste the resulting hex digest into the plugin's `manifest.json`:

```json
{
  "name": "my.step",
  "type": "action-step",
  "version": "0.1.0",
  "entry": "index.js",
  "checksum": "<the sha256 hex digest here>"
}
```

For an `action-step`, `name` is the `stepType` you use in an action, so keep it
the same as the `type` in the entry file.

If the plugin's entry file ever changes (an update, a patch), you must
recompute and update `checksum` — that's the point: an unexpected change
without a matching manifest update means the file isn't what you last
verified, and the loading service will refuse to load it rather than run it
silently.

### Writing an "integration" plugin

Everything above applies identically to `type: "integration"` — only the
`entry` file's export shape and which service loads it differ. An
`action-step` plugin's entry exports an `ActionStep` (`{ type, schema,
execute }`, loaded by `core`); an `integration` plugin's entry exports an
`IntegrationModule` (`{ name, create(deps), configSchema?, commandTypes?,
secretFields? }`, loaded by the `integrations` service — see
`packages/integrations/src/types.ts` for the full interface, and any file
under `packages/integrations/src/integrations/` for a first-party example of
the same shape).

This is the mechanism to reach for when you need a device or service with no
first-party integration and no existing generic escape hatch — the built-in
`websocket-client`/`http-poll` integrations already cover "point me at a
plain WebSocket or HTTP endpoint with some headers," with no code (headers and
mappings are set through the REST API, see `docs/features/integrations.md`). Write an
`integration` plugin instead when you need actual protocol logic: parsing a bespoke message format, a non-trivial
handshake, or anything a config form can't express.

`user-integrations/my-obs-clone/manifest.json`:

```json
{
  "name": "my-obs-clone",
  "type": "integration",
  "version": "0.1.0",
  "entry": "index.js",
  "configSchema": {
    "type": "object",
    "properties": { "url": { "type": "string" } },
    "required": ["url"]
  },
  "checksum": "<the sha256 hex digest of index.js>"
}
```

`user-integrations/my-obs-clone/index.js` — a minimal `IntegrationModule`,
compiled to plain JS the same way any other plugin entry is. It has to be an
ES module: the images' root `package.json` has `"type": "module"`, so a `.js`
file with `module.exports` fails to load (name it `.cjs` if you need CommonJS):

```js
export default {
  name: 'my-obs-clone',
  configSchema: { type: 'object', properties: { url: { type: 'string' } } },
  create({ config, publish }) {
    let connected = false;
    return {
      name: 'my-obs-clone',
      async enable(cfg) {
        // connect to cfg.url, wire up whatever events this device sends, and
        // call publish({ platform: 'internal', type: 'integration.event',
        //   source: { userId, username, displayName }, data: {...} })
        // for anything that should flow into the rest of the pipeline (triggers, overlays, etc).
        connected = true;
      },
      async disable() {
        connected = false;
      },
      isConnected() {
        return connected;
      },
    };
  },
};
```

Drop both files under `user-integrations/my-obs-clone/`, restart the
`integrations` service (or `core` for an `action-step` plugin — neither
service hot-reloads newly-added plugin files, only config edits to
already-loaded ones). It is then listed by `GET /integrations`. The Dashboard's
Integrations page only has cards for the built-ins, so set the config and
switch it on through the service's REST API:

```bash
curl -X PUT http://localhost:4004/integrations/my-obs-clone/config \
  -H "authorization: Bearer $SERVICE_TOKEN" -H 'content-type: application/json' \
  -d '{"enabled":true,"config":{"url":"ws://192.168.1.20:4455"}}'
```

It is applied within about 15 seconds.

**Name collisions are refused, not silently shadowed.** If a plugin declares
the same `name` as a built-in integration (or another already-loaded
plugin), it's skipped with a loud error at startup rather than replacing or
being replaced by the existing one — see `packages/integrations/src/registry.ts`'s
`resolveModules()`.

**This is why integration plugins live in `user-integrations/` instead of
forking `packages/integrations/src/integrations/index.ts`:** that file —
and the whole `packages/integrations` image — is upstream-owned. A
hand-edited copy either gets silently overwritten on the next image pull,
or turns into a permanent merge conflict if you're building from a source
fork. `user-integrations/` is a bind mount (Compose) / PVC (Helm) that lives
outside the versioned image entirely, so an integration dropped there
survives every upgrade untouched — same reasoning as `plugins/` for
action-step plugins, just its own directory since the two aren't the same
kind of extension.

### What this does not do

This is explicitly the **cheap, near-term mitigation**, not a real sandbox.
It does not:

- Verify who wrote the plugin or that its logic is safe — only that the
  bytes match what was declared.
- Prevent a plugin from doing anything a normal Node process can do (file
  system access, network access, arbitrary code execution) — it still runs
  in-process with full privilege, in whichever service loads its type
  (`core` for `action-step`, `integrations` for `integration`).
- Cover the `platform` or `feature` plugin types, since nothing loads either
  of those into a running registry yet (see the README's Plugins section).
  If that changes — either type ever gains a real load path via
  `importPluginEntry()` — the same checksum requirement needs to be extended
  to it, the same way it was extended from `action-step` to `integration`.

The eventual right fix, tracked as future work and **not** implemented here,
is running plugin code out-of-process (a separate worker with a narrower
permission surface) instead of `import()`-ing it directly into core. That is
a substantially larger project than this checksum check and is not a
prerequisite for this stopgap to be worth having.
