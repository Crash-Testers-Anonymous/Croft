import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { closeDb, createDb, waitForSchema } from '@streamtool/db';
import {
  createLogger,
  initOtel,
  initPyroscope,
  intEnv,
  registerGracefulShutdown,
} from '@streamtool/shared';
import { registerCaptionRoutes } from './captions-routes.js';
import { handleAiCommand } from './commands.js';
import { loadEngineConfigFromEnv, resolveChatEngine } from './engines/index.js';
import { handleStreamEvent } from './events.js';
import { createFlags } from './flags.js';
import { createHttpApp } from './http.js';
import {
  consumeEventsGroup,
  createRedisClient,
  createRedisClients,
  resolveEventsConsumerName,
  subscribeToCommands,
} from './redis.js';
import type { RespondDeps } from './respond.js';
import { loadSttConfig } from './stt.js';
import { queueChatTranslation } from './translate.js';

const log = createLogger('ai');
const PORT = Number(process.env.PORT ?? 4006);
// Proxy for "new stream" until this reads packages/db's stream_sessions table —
// resets persona 'session' memory on every restart, which is close enough for now.
const SESSION_ID = randomUUID();

// Own consumer group, separate from core's 'core-consumers' — Redis Streams consumer groups
// track delivery independently per group, so ai gets every stream entry delivered to IT exactly
// once regardless of what core (a different group) has already read/acked. This is what makes
// the two services' consumption independent: core being down/slow/restarting has no effect on
// what ai receives, and vice versa — the previous pub/sub-based subscribeToEvents had no such
// isolation (a message published while ai's process wasn't running was simply lost).
const EVENTS_CONSUMER_GROUP = process.env.AI_EVENTS_CONSUMER_GROUP ?? 'ai-consumers';
// Stable consumer identity — see resolveEventsConsumerName's own doc comment in
// @streamtool/shared and core's EVENTS_CONSUMER_NAME (packages/core/src/index.ts) for the full
// C3 background on why this replaced a hostname+pid pattern.
const EVENTS_CONSUMER_NAME = resolveEventsConsumerName('AI_CONSUMER_NAME');

async function main() {
  await initOtel('ai');
  await initPyroscope('ai');
  const flags = await createFlags(process.env, (msg) => log.warn(msg));
  const db = createDb();
  await waitForSchema(db);
  const { publisher, subscriber } = createRedisClients();
  // Dedicated connection for the events consumer-group loop — XREADGROUP's BLOCK occupies
  // whichever connection it's issued on for up to that loop's own blockMs at a time, so it can't
  // share `subscriber` (already in pub/sub mode for subscribeToCommands, which ioredis restricts
  // to (P)SUBSCRIBE/(P)UNSUBSCRIBE only) or `publisher` (used for outbound work elsewhere). Same
  // reasoning as core's own eventsConsumerRedis in packages/core/src/index.ts.
  const eventsConsumerRedis = createRedisClient();

  const engineConfig = loadEngineConfigFromEnv();
  const engine = resolveChatEngine(engineConfig);

  if (!engine) {
    log.warn(
      'no AI provider configured (set AI_PROVIDER/AI_BASE_URL, or OLLAMA_URL for the ' +
        'default Ollama provider) — persona chat/commentary/moderation features are disabled ' +
        'until one is set. The REST API and health check still work.',
    );
  } else {
    const status = await engine.checkHealth();
    if (!status.ok) {
      log.warn(
        `configured AI provider (${engineConfig.provider} @ ${engineConfig.baseUrl}) is ` +
          `unreachable: ${status.error}. Will keep retrying on each request rather than blocking startup.`,
        { provider: engineConfig.provider, baseUrl: engineConfig.baseUrl, error: status.error },
      );
    } else {
      log.info(
        `connected to ${engineConfig.provider} @ ${engineConfig.baseUrl} — models: ${status.models.join(', ') || '(none pulled yet)'}`,
        { provider: engineConfig.provider, baseUrl: engineConfig.baseUrl, models: status.models },
      );
    }
  }

  // getEngine() is passed down instead of a snapshot so a future "reconfigure without
  // restart" REST endpoint (if ever added) can swap the resolved engine in place.
  const getEngine = () => engine;
  const deps: RespondDeps = {
    db,
    publisher,
    get engine() {
      if (!engine) throw new Error('No AI provider is configured.');
      return engine;
    },
  };

  const app = createHttpApp(deps, getEngine);
  const speech = { db, publisher, engine, stt: loadSttConfig() };
  registerCaptionRoutes(app, speech);
  const server = createServer(app);

  const eventsGroup = consumeEventsGroup({
    redis: eventsConsumerRedis,
    groupName: EVENTS_CONSUMER_GROUP,
    consumerName: EVENTS_CONSUMER_NAME,
    logger: log,
    blockMs: intEnv('AI_EVENTS_BLOCK_MS', 5000),
    count: intEnv('AI_EVENTS_READ_COUNT', 32),
    claimIdleMs: intEnv('AI_EVENTS_CLAIM_IDLE_MS', 30_000),
    claimIntervalMs: intEnv('AI_EVENTS_CLAIM_INTERVAL_MS', 30_000),
    claimBatchSize: intEnv('AI_EVENTS_CLAIM_BATCH', 50),
    maxDeliveries: intEnv('AI_EVENTS_MAX_DELIVERIES', 5),
    async onEvent(event) {
      if (!engine) return;
      // Caught (not rethrown) so this resolves either way — a failed persona response is a
      // "handled failure" per the same convention core's own onInboundEvent uses (see
      // consumeEventsGroup's doc comment in @streamtool/shared): still acked, not redelivered,
      // since retrying a chat-commentary response after the fact wouldn't be meaningful anyway.
      try {
        await handleStreamEvent(deps, event, SESSION_ID, flags);
      } catch (err) {
        log.error('error handling inbound event', { error: err });
      }
    },
  });
  log.info('consuming streamtool:events:stream via consumer group', {
    group: EVENTS_CONSUMER_GROUP,
    consumer: EVENTS_CONSUMER_NAME,
  });
  eventsGroup.done.catch((err) => {
    log.error('events consumer group loop failed unrecoverably', { error: err });
    process.exit(1);
  });

  subscribeToCommands(subscriber, (command) => {
    // subscribeToCommands is now the generic @streamtool/shared version (no target filtering) —
    // every service's own commands.ts/index.ts is responsible for filtering to its own target,
    // same as twitch/tts/integrations' commands.ts already did before this consolidation.
    if (command.target !== 'ai') return;
    if (command.type === 'translate.chat') {
      void queueChatTranslation(speech, command.payload);
      return;
    }
    if (!engine) {
      log.warn(`dropping command "${command.type}" — no AI provider configured`, {
        commandType: command.type,
      });
      return;
    }
    handleAiCommand(deps, command).catch((err) => {
      log.error('error handling command', { error: err });
    });
  });

  server.listen(PORT, () => {
    log.info(`listening on :${PORT}`, { port: PORT });
  });

  registerGracefulShutdown({
    serviceName: 'ai',
    server,
    onStop: [
      () => subscriber.unsubscribe(),
      () => flags.close(),
      async () => {
        eventsGroup.stop();
        await eventsGroup.done.catch(() => {}); // already logged by the .catch() above if it rejected
      },
    ],
    redisClients: [publisher, subscriber, eventsConsumerRedis],
    pgPool: { end: closeDb },
  });
}

main().catch((err) => {
  log.error('fatal error during startup', { error: err });
  process.exit(1);
});
