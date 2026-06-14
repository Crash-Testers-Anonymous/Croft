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
  createLogger,
  type DiscoveredPlugin,
  discoverPlugins,
  importPluginEntry,
  verifyEntryChecksum,
} from '@streamtool/shared';
import { registerActionStep } from './registry.js';

const log = createLogger('core').child({ module: 'plugins' });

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

  log.info('discovered plugins', { count: discovered.length, pluginsDir });

  for (const found of discovered) {
    const { manifest, entryPath, dir } = found;
    let enabled: boolean;
    try {
      enabled = await recordPlugin(db, found);
    } catch (err) {
      log.error('failed to record plugin in the plugins table', {
        pluginName: manifest.name,
        error: err,
      });
      continue;
    }

    if (!LOADABLE_TYPES.has(manifest.type)) {
      log.warn('plugin type not loadable by core at runtime — listed in Dashboard, inactive', {
        pluginName: manifest.name,
        pluginDir: dir,
        pluginType: manifest.type,
      });
      continue;
    }

    if (!enabled) {
      log.info('plugin is disabled — skipping load', { pluginName: manifest.name });
      continue;
    }

    try {
      // Manifest checksum must be verified before the entry file is ever imported/executed —
      // see plugin-loader.ts's verifyEntryChecksum for the enforcement policy (checksum is
      // required, not optional-if-present).
      await verifyEntryChecksum(found);
    } catch (err) {
      if (err instanceof ChecksumMismatchError) {
        log.error(`REFUSING to load "${manifest.name}"`, { pluginName: manifest.name, error: err });
      } else {
        log.error(`failed to verify checksum for "${manifest.name}"`, {
          pluginName: manifest.name,
          error: err,
        });
      }
      continue;
    }

    try {
      const entry = await importPluginEntry<unknown>(entryPath);
      if (!isActionStep(entry)) {
        log.warn(
          'plugin entry does not export a valid ActionStep (expected a default export shaped { type, schema, execute }) — skipping',
          { pluginName: manifest.name, entryPath },
        );
        continue;
      }
      registerActionStep(manifest, entry);
      log.info('loaded action-step plugin', { pluginName: manifest.name, stepType: entry.type });
    } catch (err) {
      log.error('failed to load plugin', { pluginName: manifest.name, entryPath, error: err });
    }
  }
}
