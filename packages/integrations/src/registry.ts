/**
 * Wires every IntegrationModule in integrations/index.ts into a running
 * instance. This is the only file that knows about "all integrations at
 * once" — everything else (http.ts, commands.ts) is generic over whatever
 * this produces, so adding a new integration never touches those files.
 *
 * Each module is loaded independently: a bad config row (unencrypted junk
 * predating this table, hand-edited SQL, whatever) must degrade that one
 * integration to disabled rather than crash-looping the whole service —
 * decryptSecret throws on anything that isn't `<iv>:<tag>:<ct>`, and that
 * throw used to happen outside any try/catch here.
 */
import type { Database } from '@streamtool/db';
import { createLogger } from '@streamtool/shared';
import type { Redis } from 'ioredis';
import { decryptFields, getIntegrationRow } from './config.js';
import { MODULES } from './integrations/index.js';
import { publishEvent } from './redis.js';
import type { RunningIntegration } from './types.js';

const log = createLogger('integrations');

export interface LoadedIntegration {
  name: string;
  commandTypes: string[];
  instance: RunningIntegration;
  enabled: boolean;
  /** The exact object passed into this integration's create({ config, ... }) — every integration
   * module closes over this reference (`const config = deps.config`) rather than re-reading its
   * enable(config) parameter, so mutating this object's keys in place (see watchForConfigChanges)
   * is what makes a config edit on the Dashboard take effect without restarting this service. */
  configRef: Record<string, unknown>;
}

function stubInstance(name: string): RunningIntegration {
  return {
    name,
    async enable() {},
    async disable() {},
    isConnected() {
      return false;
    },
  };
}

export async function loadIntegrations(
  db: Database,
  publisher: Redis,
): Promise<LoadedIntegration[]> {
  const loaded: LoadedIntegration[] = [];
  for (const mod of MODULES) {
    let config: Record<string, unknown> = {};
    let enabled = false;
    let configOk = true;
    try {
      const row = await getIntegrationRow(db, mod.name);
      enabled = row?.enabled ?? false;
      config = decryptFields(row?.config ?? {}, mod.secretFields ?? []);
    } catch (err) {
      configOk = false;
      log.error(`${mod.name} has an unreadable config row, disabling it`, {
        integration: mod.name,
        error: err,
      });
    }

    let instance: RunningIntegration;
    try {
      instance = mod.create({
        db,
        config,
        redis: publisher,
        publish: (event) => publishEvent(publisher, event),
      });
    } catch (err) {
      log.error(`${mod.name} failed to construct, disabling it`, {
        integration: mod.name,
        error: err,
      });
      instance = stubInstance(mod.name);
      loaded.push({
        name: mod.name,
        commandTypes: mod.commandTypes ?? [],
        instance,
        enabled: false,
        configRef: config,
      });
      continue;
    }

    if (enabled && configOk) {
      try {
        await instance.enable(config);
        log.info(`${mod.name} enabled`, { integration: mod.name });
      } catch (err) {
        log.error(`${mod.name} failed to enable`, { integration: mod.name, error: err });
        enabled = false;
      }
    }
    loaded.push({
      name: mod.name,
      commandTypes: mod.commandTypes ?? [],
      instance,
      enabled,
      configRef: config,
    });
  }
  return loaded;
}

const DEFAULT_CONFIG_POLL_MS = 15_000;

/**
 * Live-reload for integration config: without this, saving a new OBS URL (or any other
 * integration's config) on the Dashboard only updates the `integrations` DB row — this service
 * keeps running with whatever it read at boot until someone restarts the container, which is not
 * obvious from the UI and reads as "the config change didn't work." Mirrors the
 * platform-account-polling pattern packages/twitch|youtube|tiktok|kick's connectors already use
 * for the identical reason (a streamer reconnecting via the Dashboard shouldn't need a restart
 * either) — same 15-30s poll-and-diff shape, just watching the `integrations` table instead of
 * `platform_accounts`.
 *
 * On a detected change: disable() the running instance (stop its old connection/timers), mutate
 * its `configRef` object's keys in place — critical, since every integration module closes over
 * that exact object rather than reading enable()'s own config parameter — then enable() again if
 * the (possibly just-changed) enabled flag is true. Every integration already implements
 * enable/disable for its own connection lifecycle, so this needs no per-integration code.
 */
export function watchForConfigChanges(
  db: Database,
  loaded: LoadedIntegration[],
  intervalMs = DEFAULT_CONFIG_POLL_MS,
): () => void {
  let stopped = false;
  let timer: NodeJS.Timeout | null = null;

  async function pollOnce(): Promise<void> {
    for (const entry of loaded) {
      const mod = MODULES.find((m) => m.name === entry.name);
      if (!mod) continue; // stub/unloadable integrations aren't in MODULES-by-name mismatch territory, but stay defensive
      let row: Awaited<ReturnType<typeof getIntegrationRow>>;
      let newConfig: Record<string, unknown>;
      try {
        row = await getIntegrationRow(db, mod.name);
        newConfig = decryptFields(row?.config ?? {}, mod.secretFields ?? []);
      } catch (err) {
        log.error(`${mod.name}: failed to poll config, keeping current state`, {
          integration: mod.name,
          error: err,
        });
        continue;
      }
      const newEnabled = row?.enabled ?? false;
      const configChanged = JSON.stringify(newConfig) !== JSON.stringify(entry.configRef);
      if (!configChanged && newEnabled === entry.enabled) continue;

      log.info(`${mod.name}: config change detected, reloading`, {
        integration: mod.name,
        enabledChanged: newEnabled !== entry.enabled,
        configChanged,
      });

      if (entry.enabled) {
        try {
          await entry.instance.disable();
        } catch (err) {
          log.error(`${mod.name}: error disabling before reload`, {
            integration: mod.name,
            error: err,
          });
        }
      }

      // Mutate in place — replacing `entry.configRef` with a new object would leave every
      // integration module's own closure pointing at the stale one.
      for (const key of Object.keys(entry.configRef)) delete entry.configRef[key];
      Object.assign(entry.configRef, newConfig);

      if (newEnabled) {
        try {
          await entry.instance.enable(entry.configRef);
          log.info(`${mod.name}: reloaded and re-enabled`, { integration: mod.name });
        } catch (err) {
          log.error(`${mod.name}: failed to re-enable after config reload`, {
            integration: mod.name,
            error: err,
          });
          entry.enabled = false;
          continue;
        }
      }
      entry.enabled = newEnabled;
    }
  }

  function schedule(): void {
    if (stopped) return;
    timer = setTimeout(() => {
      pollOnce()
        .catch((err) => log.error('config watch loop error', { error: err }))
        .finally(schedule);
    }, intervalMs);
    timer.unref();
  }

  schedule();

  return () => {
    stopped = true;
    if (timer) clearTimeout(timer);
  };
}
