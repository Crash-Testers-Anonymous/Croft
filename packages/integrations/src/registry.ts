/**
 * Wires every IntegrationModule in integrations/index.ts into a running
 * instance. This is the only file that knows about "all integrations at
 * once" — everything else (http.ts, commands.ts) is generic over whatever
 * this produces, so adding a new integration never touches those files.
 */
import type { Database } from '@streamtool/db';
import type { Redis } from 'ioredis';
import { decryptFields, getIntegrationRow } from './config.js';
import { MODULES } from './integrations/index.js';
import { publishEvent } from './redis.js';
import type { RunningIntegration } from './types.js';

export interface LoadedIntegration {
  name: string;
  commandTypes: string[];
  instance: RunningIntegration;
  enabled: boolean;
}

export async function loadIntegrations(
  db: Database,
  publisher: Redis,
): Promise<LoadedIntegration[]> {
  const loaded: LoadedIntegration[] = [];
  for (const mod of MODULES) {
    const row = await getIntegrationRow(db, mod.name);
    const config = decryptFields(row?.config ?? {}, mod.secretFields ?? []);
    const instance = mod.create({
      db,
      config,
      publish: (event) => publishEvent(publisher, event),
    });
    const enabled = row?.enabled ?? false;
    if (enabled) {
      try {
        await instance.enable(config);
        console.log(`[integrations] ${mod.name} enabled`);
      } catch (err) {
        console.error(`[integrations] ${mod.name} failed to enable:`, err);
      }
    }
    loaded.push({ name: mod.name, commandTypes: mod.commandTypes ?? [], instance, enabled });
  }
  return loaded;
}
