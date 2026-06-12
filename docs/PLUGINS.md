# Plugins and SDK

See the root [README](../README.md#plugins) for how discovery/loading works
day-to-day. This doc covers plugin trust: what verification exists, what it
does and doesn't protect against, and how to compute the value you need to
set.

## Plugin trust and verification

A plugin dropped into the `plugins/` volume with a valid `manifest.json` and
an `entry` file gets loaded and executed with **full, unsandboxed Node
privilege** the next time core starts — same process, same permissions, no
isolation. There is currently no signing, no allowlist, and no sandbox around
plugin code. This checksum check is a narrow, cheap stopgap against one
specific risk: **silent tampering or substitution** of a plugin's entry file
after an operator has already decided to trust its exact content. It does
**not** make an untrusted plugin safe to run — only verified reproduction of
a file you already chose to trust.

### How it works

Every plugin manifest that core loads as executable code (currently only
`type: "action-step"` — see `packages/core/src/plugins/discovery.ts`'s
`LOADABLE_TYPES`) must declare a `checksum` field: the SHA-256 hex digest of
the `entry` file's contents.

- **Missing checksum → refused.** A manifest with no `checksum` field is not
  loaded. There are zero real third-party plugins shipping today (the
  `plugins/` volume is empty by default — see `plugins/.gitkeep`), so
  requiring this from day one costs nothing and closes the "silently trust
  anything dropped in the folder" gap the check exists to close.
- **Mismatch → refused.** If the computed digest doesn't match the declared
  one, the plugin is not loaded — the file changed since the checksum was
  set, whether by an honest edit that forgot to update the manifest or by
  tampering.
- **One bad plugin doesn't block the others.** A rejected plugin is logged
  loudly and skipped; every other valid plugin in the same `plugins/`
  directory still loads normally, and core still starts.
- **First-party built-in action steps are unaffected.** Built-ins
  (`packages/core/src/plugins/builtin.ts`) register directly via
  `registerActionStep()` with a synthetic manifest and never go through
  `discoverPlugins()`/`plugin-loader.ts` at all — they're a separate,
  in-repo, trusted-by-definition path, not a directory scan of untrusted
  input. This checksum requirement only applies to plugins discovered from
  the `plugins/` volume.

### Computing a plugin's checksum

Before installing a third-party plugin, compute the checksum of its `entry`
file and put it in the plugin's `manifest.json`:

```bash
# Node one-liner (no dependencies)
node -e "console.log(require('crypto').createHash('sha256').update(require('fs').readFileSync('plugins/my-plugin/index.js')).digest('hex'))"

# or, on most Unix systems
sha256sum plugins/my-plugin/index.js
```

or use the small operator helper script in this repo:

```bash
npx tsx packages/core/scripts/checksum-plugin.ts plugins/my-plugin/index.js
```

Paste the resulting hex digest into the plugin's `manifest.json`:

```json
{
  "name": "my-plugin",
  "type": "action-step",
  "version": "0.1.0",
  "entry": "index.js",
  "checksum": "<the sha256 hex digest here>"
}
```

If the plugin's entry file ever changes (an update, a patch), you must
recompute and update `checksum` — that's the point: an unexpected change
without a matching manifest update means the file isn't what you last
verified, and core will refuse to load it rather than run it silently.

### What this does not do

This is explicitly the **cheap, near-term mitigation**, not a real sandbox.
It does not:

- Verify who wrote the plugin or that its logic is safe — only that the
  bytes match what was declared.
- Prevent a plugin from doing anything a normal Node process can do (file
  system access, network access, arbitrary code execution) — it still runs
  in-process with full privilege.
- Cover plugin `type`s other than `action-step`, since core doesn't load any
  other type into a running registry today (see the README's Plugins
  section). If that changes — a `platform` or `integration` type ever gains
  a real load path via `importPluginEntry()` — the same checksum requirement
  needs to be extended to it.

The eventual right fix, tracked as future work and **not** implemented here,
is running plugin code out-of-process (a separate worker with a narrower
permission surface) instead of `import()`-ing it directly into core. That is
a substantially larger project than this checksum check and is not a
prerequisite for this stopgap to be worth having.
