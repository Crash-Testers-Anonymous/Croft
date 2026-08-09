/**
 * Discovers "integration"-type plugins from the shared plugins/ volume, the same
 * discoverPlugins()/verifyEntryChecksum()/importPluginEntry() pipeline
 * packages/core/src/plugins/discovery.ts already uses for "action-step" plugins.
 *
 * Before this file existed, the only way to add an integration was to write
 * packages/integrations/src/integrations/<name>.ts and add it to MODULES in
 * integrations/index.ts — a code change requiring a rebuild of this service's image. Worse, on a
 * `git pull`/image upgrade from upstream, integrations/index.ts ships as part of the repo, so a
 * user's local edit to it either gets silently overwritten (consuming prebuilt images) or becomes
 * a merge conflict on every future upstream PR touching that file (maintaining a source fork).
 *
 * This gives user-authored integrations the same home action-step plugins already have: the
 * bind-mounted plugins/ volume (docker-compose.yml) / plugins PVC (Helm), which lives outside the
 * versioned image and survives upgrades untouched. A plugin's entry file just needs to default-export
 * an IntegrationModule (packages/integrations/src/types.ts) instead of an ActionStep.
 */
import {
  ChecksumMismatchError,
  createLogger,
  discoverPlugins,
  importPluginEntry,
  verifyEntryChecksum,
} from '@streamtool/shared';
import type { IntegrationModule } from './types.js';

const log = createLogger('integrations').child({ module: 'plugins' });

function isIntegrationModule(value: unknown): value is IntegrationModule {
  return (
    !!value &&
    typeof value === 'object' &&
    typeof (value as IntegrationModule).name === 'string' &&
    typeof (value as IntegrationModule).create === 'function'
  );
}

/**
 * Scans pluginsDir for "integration"-type manifests and returns the ones that load cleanly. A bad
 * plugin (checksum mismatch, malformed entry, wrong export shape) is logged and skipped — it never
 * prevents the built-in integrations or any other plugin from loading. Missing pluginsDir (nothing
 * mounted) returns an empty array, same as core's loadPlugins().
 */
export async function loadIntegrationPlugins(pluginsDir: string): Promise<IntegrationModule[]> {
  const discovered = await discoverPlugins(pluginsDir);
  const modules: IntegrationModule[] = [];

  for (const found of discovered) {
    const { manifest, entryPath } = found;
    if (manifest.type !== 'integration') continue; // action-step/platform/feature belong to other loaders

    try {
      await verifyEntryChecksum(found);
    } catch (err) {
      if (err instanceof ChecksumMismatchError) {
        log.error(`REFUSING to load integration plugin "${manifest.name}"`, {
          pluginName: manifest.name,
          error: err,
        });
      } else {
        log.error(`failed to verify checksum for integration plugin "${manifest.name}"`, {
          pluginName: manifest.name,
          error: err,
        });
      }
      continue;
    }

    try {
      const entry = await importPluginEntry<unknown>(entryPath);
      if (!isIntegrationModule(entry)) {
        log.warn(
          'integration plugin entry does not export a valid IntegrationModule (expected a default export shaped { name, create }) — skipping',
          { pluginName: manifest.name, entryPath },
        );
        continue;
      }
      modules.push(entry);
      log.info('loaded integration plugin', { pluginName: manifest.name, entryPath });
    } catch (err) {
      log.error('failed to load integration plugin', {
        pluginName: manifest.name,
        entryPath,
        error: err,
      });
    }
  }

  return modules;
}
