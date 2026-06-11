/**
 * Wires the Phase 13 plugin SDK (packages/shared's discoverPlugins/importPluginEntry) into core
 * at startup. This is the real, if intentionally narrow, first cut: only the "action-step" plugin
 * type is actually loaded into the running process. "platform", "integration", and "feature"
 * plugins have no registry to load into yet on this side — core doesn't have a pluggable
 * connector/integration slot the way it has actionStepRegistry, so a manifest of one of those
 * types is recorded (so the Dashboard's Plugins page reflects what's on disk) but not activated.
 * Extending those types means giving each one somewhere real to register, which is future work,
 * not a silent no-op left over from this pass.
 *
 * Every discovered plugin (any type) is upserted into the `plugins` table so the Dashboard's
 * Plugins page shows what's actually on the `plugins/` volume instead of a permanently empty
 * table. `enabled` is seeded true only the first time a plugin is seen — after that, the
 * streamer's toggle (PATCH /plugins/:id, packages/dashboard's togglePlugin) is authoritative.
 * NOTE: toggling a plugin off only takes effect on the next core restart — this is
 * startup-discovery only, there's no live file watch or hot-unregister (see the README's Plugins
 * section, which used to overclaim file-watching support and has been corrected to match).
 */

import type { Database } from '@streamtool/db';
import { plugins as pluginsTable } from '@streamtool/db';
import {
  type ActionStep,
  ChecksumMismatchError,
  type DiscoveredPlugin,
  discoverPlugins,
  importPluginEntry,
  verifyEntryChecksum,
} from '@streamtool/shared';
import { registerActionStep } from './registry.js';

const LOADABLE_TYPES = new Set(['action-step']);

function isActionStep(value: unknown): value is ActionStep {
  return (
    !!value &&
    typeof value === 'object' &&
    typeof (value as ActionStep).type === 'string' &&
    typeof (value as ActionStep).execute === 'function'
  );
}

async function recordPlugin(db: Database, discovered: DiscoveredPlugin): Promise<boolean> {
  const { manifest } = discovered;
  const [row] = await db
    .insert(pluginsTable)
    .values({ name: manifest.name, type: manifest.type, enabled: true, config: {} })
    .onConflictDoUpdate({
      target: pluginsTable.name,
      // Only the type is kept in sync with disk — `enabled` and `config` are operator-owned
      // once a plugin has been seen, so a redeploy can't silently re-enable something a
      // streamer turned off, or clobber config they set from the Dashboard.
      set: { type: manifest.type },
    })
    .returning({ enabled: pluginsTable.enabled });
  return row?.enabled ?? true;
}

/** Discovers plugins under `pluginsDir` and loads the ones core knows how to run. */
export async function loadPlugins(db: Database, pluginsDir: string): Promise<void> {
  const discovered = await discoverPlugins(pluginsDir);
  if (discovered.length === 0) return;

  console.log(`[plugins] found ${discovered.length} plugin(s) under ${pluginsDir}`);

  for (const found of discovered) {
    const { manifest, entryPath, dir } = found;
    let enabled: boolean;
    try {
      enabled = await recordPlugin(db, found);
    } catch (err) {
      console.error(`[plugins] failed to record "${manifest.name}" in the plugins table:`, err);
      continue;
    }

    if (!LOADABLE_TYPES.has(manifest.type)) {
      console.warn(
        `[plugins] "${manifest.name}" (${dir}) is type "${manifest.type}" — core does not load ` +
          'that type at runtime yet (only "action-step" is wired up). Listed in the Dashboard, inactive.',
      );
      continue;
    }

    if (!enabled) {
      console.log(`[plugins] "${manifest.name}" is disabled — skipping load.`);
      continue;
    }

    try {
      // Manifest checksum must be verified before the entry file is ever imported/executed —
      // see plugin-loader.ts's verifyEntryChecksum for the enforcement policy (checksum is
      // required, not optional-if-present).
      await verifyEntryChecksum(found);
    } catch (err) {
      if (err instanceof ChecksumMismatchError) {
        console.error(`[plugins] REFUSING to load "${manifest.name}": ${err.message}`);
      } else {
        console.error(`[plugins] failed to verify checksum for "${manifest.name}":`, err);
      }
      continue;
    }

    try {
      const entry = await importPluginEntry<unknown>(entryPath);
      if (!isActionStep(entry)) {
        console.warn(
          `[plugins] "${manifest.name}" entry at ${entryPath} does not export a valid ActionStep ` +
            '(expected a default export shaped { type, schema, execute }) — skipping.',
        );
        continue;
      }
      registerActionStep(manifest, entry);
      console.log(`[plugins] loaded action-step plugin "${manifest.name}" -> "${entry.type}"`);
    } catch (err) {
      console.error(`[plugins] failed to load "${manifest.name}" from ${entryPath}:`, err);
    }
  }
}
