/**
 * Room lights through the Home Assistant REST API. Stream events set a light effect and the
 * lights are restored afterwards; `!light <colour>` (core's lights.colour step) does the same.
 * Settings live in this integration's row, edited on the Dashboard's Room Lights page.
 */
import { type Database, lightSnapshots } from '@streamtool/db';
import {
  consumeEventsGroup,
  createLogger,
  DEFAULT_THEME,
  type EventParts,
  lightRuleFor,
  normaliseLightsSettings,
  parseColour,
  resolveEventsConsumerName,
  type StreamEvent,
} from '@streamtool/shared';
import { eq } from 'drizzle-orm';
import type { IntegrationDeps, IntegrationModule, RunningIntegration } from '../types.js';
import {
  haClient,
  LightController,
  type SavedLight,
  type SnapshotStore,
} from './homeassistant-lights.js';

const log = createLogger('integrations');

const EVENTS_GROUP = 'integrations-lights';
/** Events older than this (a backlog after downtime) no longer light anything up. */
const STALE_EVENT_MS = 60_000;

export function dbSnapshotStore(db: Database): SnapshotStore {
  return {
    async load() {
      const [row] = await db.select().from(lightSnapshots).where(eq(lightSnapshots.id, 1));
      if (!row) return null;
      return {
        lights: row.lights as SavedLight[],
        takenAt: row.takenAt.getTime(),
        restoreAt: row.restoreAt.getTime(),
      };
    },
    async save(snapshot) {
      const values = {
        lights: snapshot.lights,
        takenAt: new Date(snapshot.takenAt),
        restoreAt: new Date(snapshot.restoreAt),
      };
      await db
        .insert(lightSnapshots)
        .values({ id: 1, ...values })
        .onConflictDoUpdate({ target: lightSnapshots.id, set: values });
    },
    async clear() {
      await db.delete(lightSnapshots).where(eq(lightSnapshots.id, 1));
    },
  };
}

function create(deps: IntegrationDeps): RunningIntegration {
  // The registry mutates this object when the Dashboard saves, so read it on every use.
  const config = deps.config;
  const settings = () => normaliseLightsSettings(config);
  const client = () => {
    const token = String(config.accessToken ?? '');
    if (!settings().url || !token) throw new Error('Home Assistant URL and token are not set');
    return haClient(settings().url, token);
  };
  const lights = new LightController(
    client,
    dbSnapshotStore(deps.db),
    () => settings().entities,
    (message, error) => log.warn(message, { integration: 'homeassistant', error }),
  );

  let running = false;
  let lastError: string | null = null;
  let stopEvents: (() => void) | null = null;

  const apply = async (effect: Parameters<LightController['effect']>[0]) => {
    try {
      await lights.effect(effect);
      lastError = null;
      return { ok: true };
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
      return { ok: false, error: lastError };
    }
  };

  async function onEvent(event: StreamEvent, parts: EventParts): Promise<void> {
    if (!running || Date.now() - Date.parse(event.timestamp) > STALE_EVENT_MS) return;
    const rule = lightRuleFor(settings(), event.type);
    if (!rule) return;
    await parts.once('light', async (begin) => {
      begin();
      // Not awaited: a slow Home Assistant must not back the event stream up.
      void apply(rule).then((result) => {
        if (!result.ok) log.warn('light effect failed', { event: event.type, error: result.error });
      });
    });
  }

  return {
    name: 'homeassistant',
    async enable() {
      running = true;
      const redis = deps.redis.duplicate(); // the read loop blocks its connection
      const group = consumeEventsGroup({
        redis,
        groupName: EVENTS_GROUP,
        consumerName: resolveEventsConsumerName('INTEGRATIONS_CONSUMER_NAME'),
        onEvent,
        logger: log,
      });
      group.done
        .catch((error) => log.error('light event consumer stopped', { error }))
        .finally(() => redis.disconnect());
      stopEvents = group.stop;
      lights.recover().catch((error) => log.warn('could not restore the lights', { error }));
    },
    async disable() {
      running = false;
      stopEvents?.();
      stopEvents = null;
      await lights.restore().catch((error) => log.warn('could not restore the lights', { error }));
    },
    isConnected() {
      return running && lastError === null;
    },
    lastError: () => lastError,
    async handleCommand(type, payload) {
      if (type !== 'lights.colour') return { ok: false, error: `unknown command ${type}` };
      const { commandEnabled, commandSeconds } = settings();
      const colour = parseColour(payload.colour);
      if (!running || !commandEnabled || !colour) return { ok: true };
      return apply({ colour, brightness: 100, mode: 'solid', seconds: commandSeconds });
    },
    registerRoutes(router) {
      router.get('/entities', (_req, res) => {
        Promise.resolve()
          .then(() => client().listLights())
          .then((entities) => res.json(entities))
          .catch((err) => res.status(502).json({ error: String(err.message ?? err) }));
      });
      router.post('/test', (req, res) => {
        const colour = parseColour(req.body?.colour) ?? DEFAULT_THEME.primary;
        void apply({ colour, brightness: 100, mode: 'flash', seconds: 4 }).then((result) =>
          res.status(result.ok ? 200 : 502).json(result),
        );
      });
    },
  };
}

export const homeAssistantModule: IntegrationModule = {
  name: 'homeassistant',
  secretFields: ['accessToken'],
  commandTypes: ['lights.colour'],
  create,
};
