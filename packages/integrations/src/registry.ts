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
    loaded.push({ name: mod.name, commandTypes: mod.commandTypes ?? [], instance, enabled });
  }
  return loaded;
}
