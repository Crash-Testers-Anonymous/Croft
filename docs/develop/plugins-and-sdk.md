# Plugins and SDK

Platform connectors, integrations, and action steps all conform to one of
three small interfaces (`packages/shared/src/plugin.ts`), so a new one can
be added by writing a file and registering it — no core service internals
change. Every built-in platform/integration/action-step in this repo is a
working example of these same interfaces; nothing first-party gets special
treatment.

## Manifest

Every plugin (of any type) has a manifest:

```ts
interface PluginManifest {
  name: string;
  type: 'platform' | 'integration' | 'action-step' | 'feature';
  version: string;
  entry: string;              // path to compiled JS entry point, relative to the plugin's own dir
  configSchema?: Record<string, unknown>;  // JSON Schema describing the config; informational
  migrations?: string;        // optional path to namespaced Drizzle migrations this plugin owns
  checksum?: string;          // sha256 hex of the entry file — required for any loadable type (action-step, integration)
}
```

## The three interfaces

```ts
interface PlatformConnector<TConfig = unknown> {
  connect(config: TConfig): Promise<void>;
  disconnect(): Promise<void>;
  isConnected(): boolean;
}

interface Integration<TConfig = unknown> {
  name: string;
  enable(config: TConfig): Promise<void>;
  disable(): Promise<void>;
  isConnected(): boolean;
}

interface ActionStep<TParams = Record<string, unknown>> {
  type: string;
  schema: Record<string, unknown>;    // JSON Schema for params; informational, core doesn't validate against it
  execute(context: ActionStepContext, params: TParams): Promise<ActionStepResult>;
}

interface ActionStepContext {
  event: StreamEvent;
  getVariable(scope: 'global' | 'user', key: string, userId?: string): Promise<unknown>;
  setVariable(scope: 'global' | 'user', key: string, value: unknown, userId?: string): Promise<void>;
  emit(event: Omit<StreamEvent, 'id' | 'timestamp'>): Promise<void>;
  log(message: string): void;
}

interface ActionStepResult {
  ok: boolean;
  error?: string;
  output?: unknown;
}
```

An integration loaded by the `integrations` service implements a larger
interface, `IntegrationModule` — see
[Example: Custom Integration](examples/custom-integration.md).

`packages/core/src/plugins/builtin.ts` is the clearest reference
implementation for `ActionStep` — every built-in step in
[Action Steps Reference](../features/action-steps.md) is registered the same
way, via `registerActionStep(manifest, step)` into a `PluginRegistry<T>`
(`packages/shared/src/plugin-loader.ts`).

## Registering a plugin today

Right now, every first-party plugin (built-in action steps, dispatch steps,
platform connectors, integrations) registers **programmatically** — a
service imports the module and calls `registerActionStep(...)` /
equivalent at boot. `core`'s `GET /action-steps` (see
[REST API Reference](rest-api.md)) returns whatever's registered in
that process, which is how the Dashboard's Actions editor discovers
available step types.

## On-disk plugin discovery (`plugins/` and `user-integrations/` volumes) — status

`packages/shared/src/plugin-loader.ts` exports `discoverPlugins(rootDir)`,
which scans a directory of plugin subfolders (each containing a
`manifest.json`) and validates/resolves them. Two services wire this into
their own boot sequence, each loading a different plugin `type` from its
**own, separate** directory — these used to share one `plugins/` volume;
`integrations` was split off onto its own `user-integrations/` volume
(`packages/integrations/src/user-integrations.ts`) since an
action-step-shaped extension point and a whole external-service-connector
extension point are different enough that sharing one directory read as
confusing rather than convenient, not because of any technical reuse
constraint:

- **`core`** (`packages/core/src/plugins/discovery.ts`, `loadPlugins(db,
  pluginsDir)`) — loads `type: "action-step"` from `PLUGINS_DIR` (defaults
  to `<cwd>/plugins`), matching the `plugins/` volume mount in
  `docker-compose.yml` / the Helm chart's `plugins-pvc.yaml`, mounted at
  `/repo/plugins`.
- **`integrations`** (`packages/integrations/src/user-integrations.ts`,
  `loadUserIntegrations(userIntegrationsDir)`) — loads `type: "integration"`
  from `USER_INTEGRATIONS_DIR` (defaults to `<cwd>/user-integrations`),
  matching the dedicated `user-integrations/` volume mount in
  `docker-compose.yml` / the Helm chart's `user-integrations-pvc.yaml`,
  mounted at `/repo/user-integrations` — **not** the same volume/mount as
  `core`'s `plugins/`.

A manifest of any other `type` dropped into either directory is skipped,
not an error — each service's loader is scoped to exactly one type. Both
loaders reuse the same underlying `discoverPlugins()`/checksum-verification
pipeline, just pointed at different directories and different target
shapes (`ActionStep` vs. `IntegrationModule`). Loading runs after
migrations/Redis setup and before the HTTP server starts listening, but a
bad plugin never aborts boot — every per-plugin failure is caught and
logged, and the rest of startup proceeds.

**What actually happens per discovered plugin, every boot of the service
that owns its type:**

1. **`core` only** — every discovered plugin (any type) is upserted into
   the `plugins` Postgres table (`name`, `type`, `enabled`, `config`),
   which `GET /plugins` returns. `enabled` seeds `true` on first sight only; a
   later redeploy re-syncs `type` but never touches `enabled`/`config` again, so an
   operator's own toggle/config can't be silently clobbered by a restart.
2. **Type routing.** `core` only *activates* `type: "action-step"`;
   `integrations` only activates `type: "integration"`.
   `platform`/`feature` plugins are recorded by `core` (so they're in
   `GET /plugins`) but never activated by anything — neither
   service has a connector/feature slot to load them *into* yet.
3. The plugin's checksum is verified (see below) before its entry file is
   ever imported. A missing or mismatched checksum means that one plugin is
   skipped — logged, not fatal to the others.
4. The entry file is `import()`ed. For `action-step`, the default export
   must structurally match `ActionStep` (`{ type: string, execute:
   function }`) and is registered via `registerActionStep(manifest, entry)`
   — same registry the built-in steps use, so it shows up in `GET
   /action-steps` and the Dashboard's Actions editor exactly like a
   first-party step. The registry goes by the **manifest's `name`**: that is
   the `stepType` an action uses, so make it the same as the entry's `type`.
   For `integration`, the default export must
   structurally match `IntegrationModule` (`{ name: string, create:
   function }`) and is merged into `integrations`' module list alongside
   the built-in `MODULES` — see `resolveModules()` in
   `packages/integrations/src/registry.ts`. **Name collisions are refused,
   not silently shadowed**: a plugin whose `name` matches a built-in (or
   another already-loaded plugin) is skipped with a loud startup error.

Entry files are ES modules: write `export default { ... }`. The images' root
`package.json` has `"type": "module"`, so a `.js` file with `module.exports`
fails to load; name it `.cjs` if you want CommonJS.

**No hot reload.** Toggling a plugin's `enabled` flag or editing its files
only takes effect on the owning service's next restart — there's no file
watcher, no live unregister, for either type.

**Dashboard visibility, precisely:** the Dashboard's Plugins page
(`/plugins`) currently reads `GET /action-steps` (the registry of what
`core` has *loaded*), not `GET /plugins` (the raw table of everything
`core` has *discovered*, including inactive `platform`/`feature` entries)
— it's explicitly a read-only status view for action-step plugins, not a
control surface. Loaded `integration` plugins are in `GET /integrations` of
the `integrations` service, but the Integrations page only has cards for the
built-ins: configure yours with `PUT /integrations/<name>/config` (see
[Example: Custom Integration](examples/custom-integration.md)). There's no
enable/disable toggle for a plugin's *presence* in either UI;
flipping an action-step off means editing its DB row directly (or removing
its folder from the volume) and restarting `core`.

If you're building a third-party plugin against this repo, your options
are:

1. **Action-step or integration plugin, no code changes to this repo** —
   write a manifest + entry file, drop it in `core`'s `plugins/` volume
   (action-step) or `integrations`' own `user-integrations/` volume
   (integration — a separate mount, see above), checksum it, restart the
   owning service. This is the supported path for both types — see
   [Example: Custom Plugin](examples/custom-plugin.md) (action-step) and
   [Example: Custom Integration](examples/custom-integration.md) (integration)
   for full worked examples.
2. **Vendor it in** — for `PlatformConnector` (the one type with no load
   path at all yet), or for an `integration`/`action-step` you want to
   contribute back so every install gets it, add your implementation as a
   new file under the relevant service's `src/` and register it alongside
   the built-ins (`builtin.ts` for action steps,
   `packages/integrations/src/integrations/index.ts`'s `MODULES` array for
   integrations). See [Example: Custom Integration](examples/custom-integration.md)'s
   "Path B."

Check `packages/core/src/plugins/discovery.ts`,
`packages/integrations/src/user-integrations.ts`, and each service's `src/index.ts`
before assuming any of the above — this page summarizes; the code is the
source of truth on drift.

## Manifest validation rules

`discoverPlugins()` enforces, for every `manifest.json` it finds:

- Required fields: `name`, `type`, `version`, `entry`
- `type` must be one of `platform`, `integration`, `action-step`, `feature`
- `entry` is resolved relative to the plugin's own directory and **must
  not escape it** (`resolveEntryPath` rejects `../`-style traversal) — a
  manifest is untrusted input
- A missing plugin directory (or missing `manifest.json`) is treated as "no
  plugin here," not an error — the volume is allowed to be empty

`loadPlugins()` (`core`) and `loadUserIntegrations()` (`integrations`)
additionally enforce, before either will import an entry file for a
loadable plugin of their respective type:

- `manifest.checksum` must be present — if it's missing, the plugin is
  refused (`ChecksumMismatchError`), not silently loaded unchecked.
- The checksum must equal the sha256 hex digest of the entry file's bytes.
  Compute it with `npx tsx packages/core/scripts/checksum-plugin.ts
  <path/to/entry.js>`, `sha256sum <path/to/entry.js>`, or the one-liner in
  that script's header comment.
- This is **self-certifying tamper/corruption detection, not a security
  sandbox** — a loaded plugin still runs with full, unsandboxed Node
  privilege in whichever process loads it (`core` or `integrations`). See
  `docs/develop/plugin-files.md` for the full threat-model writeup (what this does and,
  explicitly, does not protect against) and the repo root `README.md`'s
  "Plugins" section for the narrative walkthrough of discovery/loading
  day-to-day.

## Adding a new integration (walkthrough)

The most common extension point, and the one with two supported paths —
plugin (no repo changes, your install only) or vendored-in (a PR, ships for
everyone). Using `packages/integrations/src/integrations/kofi.ts` as a
template either way:

1. Define a `<Name>Config` interface for whatever config fields you need.
2. Implement `enable(config)` / `disable()` / `isConnected()`.
3. If it's webhook-driven, register a route under
   `/integrations/<name>/webhook` (see the `kofi`/`patreon`/`paypal`/
   `throne` files for the pattern — signature/token verification happens
   here, not through the shared `SERVICE_TOKEN` middleware).
4. Normalize whatever payload you receive into a `StreamEvent` and pass it to
   the `publish()` your module gets — see [Architecture](architecture.md) for
   the schema.
5. Either: write a `manifest.json` (`type: "integration"`), checksum your
   compiled entry file, and drop both into `integrations`' own
   `user-integrations/` volume (**not** `core`'s `plugins/` volume — the
   two are separate mounts, see above) — or add your module to the
   `MODULES` array in
   `packages/integrations/src/integrations/index.ts` if you're vendoring
   it in. `packages/integrations/src/registry.ts` (`loadIntegrations`)
   merges both sources and loads every entry generically, decrypting its
   config and calling `enable()`. A vendored-in one also needs a card in
   `packages/dashboard/lib/integrations-schema.ts`.

See [Example: Custom Integration](examples/custom-integration.md) for a
complete, runnable version of this walkthrough covering both paths, and
[Example: Custom Plugin](examples/custom-plugin.md) for the on-disk
action-step path (manifest + checksum, no repo code changes at all).
