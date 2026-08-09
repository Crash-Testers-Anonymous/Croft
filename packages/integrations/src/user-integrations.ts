/**
 * Discovers "integration"-type plugins from a dedicated user-integrations/ volume — deliberately
 * NOT the same plugins/ volume core scans for "action-step" plugins. Those are a different kind
 * of extension (small scripted action steps vs. whole external-service connectors with their own
 * config schema, webhook routes, and connection lifecycle), and sharing one directory between two
 * unrelated manifest sets read as confusing rather than convenient. Reuses the same
 * discoverPlugins()/verifyEntryChecksum()/importPluginEntry() pipeline packages/core/src/plugins/
 * discovery.ts uses — same trust model, same checksum requirement, just pointed at a different
 * directory and a different target shape.
 *
 * Before this existed, the only way to add an integration was to write
 * packages/integrations/src/integrations/<name>.ts and add it to MODULES in
 * integrations/index.ts — a code change requiring a rebuild of this service's image. Worse, on a
 * `git pull`/image upgrade from upstream, integrations/index.ts ships as part of the repo, so a
 * user's local edit to it either gets silently overwritten (consuming prebuilt images) or becomes
 * a merge conflict on every future upstream PR touching that file (maintaining a source fork).
 *
 * This gives user-authored integrations a home outside the versioned image entirely, so they
 * survive every upgrade untouched. A plugin's entry file just needs to default-export an
 * IntegrationModule (packages/integrations/src/types.ts).
 */
import {
  ChecksumMismatchError,
  createLogger,
  discoverPlugins,
  importPluginEntry,
  verifyEntryChecksum,
} from '@streamtool/shared';
import type { IntegrationModule } from './types.js';

const log = createLogger('integrations').child({ module: 'user-integrations' });

function isIntegrationModule(value: unknown): value is IntegrationModule {
  return (
    !!value &&
    typeof value === 'object' &&
    typeof (value as IntegrationModule).name === 'string' &&
    typeof (value as IntegrationModule).create === 'function'
  );
}

/**
 * Scans userIntegrationsDir for "integration"-type manifests and returns the ones that load
 * cleanly. A bad entry (checksum mismatch, malformed file, wrong export shape) is logged and
 * skipped — it never prevents a built-in integration or any other user integration from loading.
 * A manifest of any other type (someone dropped an action-step plugin in here by mistake) is
 * skipped too, not an error — this directory is scoped to "integration" only, but being lenient
 * about a stray manifest costs nothing. Missing userIntegrationsDir (nothing mounted) returns an
 * empty array, same as core's loadPlugins().
 */
export async function loadUserIntegrations(
  userIntegrationsDir: string,
): Promise<IntegrationModule[]> {
  const discovered = await discoverPlugins(userIntegrationsDir);
  const modules: IntegrationModule[] = [];

  for (const found of discovered) {
    const { manifest, entryPath } = found;
    if (manifest.type !== 'integration') continue; // this directory is scoped to "integration" — anything else isn't ours to load

    try {
      await verifyEntryChecksum(found);
    } catch (err) {
      if (err instanceof ChecksumMismatchError) {
        log.error(`REFUSING to load user integration "${manifest.name}"`, {
          integrationName: manifest.name,
          error: err,
        });
      } else {
        log.error(`failed to verify checksum for user integration "${manifest.name}"`, {
          integrationName: manifest.name,
          error: err,
        });
      }
      continue;
    }

    try {
      const entry = await importPluginEntry<unknown>(entryPath);
      if (!isIntegrationModule(entry)) {
        log.warn(
          'user integration entry does not export a valid IntegrationModule (expected a default export shaped { name, create }) — skipping',
          { integrationName: manifest.name, entryPath },
        );
        continue;
      }
      modules.push(entry);
      log.info('loaded user integration', { integrationName: manifest.name, entryPath });
    } catch (err) {
      log.error('failed to load user integration', {
        integrationName: manifest.name,
        entryPath,
        error: err,
      });
    }
  }

  return modules;
}
