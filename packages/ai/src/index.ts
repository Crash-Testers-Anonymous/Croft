import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { closeDb, createDb } from '@streamtool/db';
import { initOtel, registerGracefulShutdown } from '@streamtool/shared';
import { handleAiCommand } from './commands.js';
import { loadEngineConfigFromEnv, resolveChatEngine } from './engines/index.js';
import { handleStreamEvent } from './events.js';
import { createHttpApp } from './http.js';
import { createRedisClients, subscribeToCommands, subscribeToEvents } from './redis.js';
import type { RespondDeps } from './respond.js';

const PORT = Number(process.env.PORT ?? 4006);
// Proxy for "new stream" until this reads packages/db's stream_sessions table —
// resets persona 'session' memory on every restart, which is close enough for now.
const SESSION_ID = randomUUID();

async function main() {
  await initOtel('ai');
  const db = createDb();
  const { publisher, subscriber } = createRedisClients();

  const engineConfig = loadEngineConfigFromEnv();
  const engine = resolveChatEngine(engineConfig);

  if (!engine) {
    console.warn(
      '[ai] no AI provider configured (set AI_PROVIDER/AI_BASE_URL, or OLLAMA_URL for the ' +
        'default Ollama provider) — persona chat/commentary/moderation features are disabled ' +
        'until one is set. The REST API and health check still work.',
    );
  } else {
    const status = await engine.checkHealth();
    if (!status.ok) {
      console.warn(
        `[ai] configured AI provider (${engineConfig.provider} @ ${engineConfig.baseUrl}) is ` +
          `unreachable: ${status.error}. Will keep retrying on each request rather than blocking startup.`,
      );
    } else {
      console.log(
        `[ai] connected to ${engineConfig.provider} @ ${engineConfig.baseUrl} — models: ${status.models.join(', ') || '(none pulled yet)'}`,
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
  const server = createServer(app);

  subscribeToEvents(subscriber, (event) => {
    if (!engine) return;
    handleStreamEvent(deps, event, SESSION_ID).catch((err) => {
      console.error('[ai] error handling inbound event:', err);
    });
  });

  subscribeToCommands(subscriber, (command) => {
    // subscribeToCommands is now the generic @streamtool/shared version (no target filtering) —
    // every service's own commands.ts/index.ts is responsible for filtering to its own target,
    // same as twitch/tts/integrations' commands.ts already did before this consolidation.
    if (command.target !== 'ai') return;
    if (!engine) {
      console.warn(`[ai] dropping command "${command.type}" — no AI provider configured`);
      return;
    }
    handleAiCommand(deps, command).catch((err) => {
      console.error('[ai] error handling command:', err);
    });
  });

  server.listen(PORT, () => {
    console.log(`[ai] listening on :${PORT}`);
  });

  registerGracefulShutdown({
    serviceName: 'ai',
    server,
    onStop: [() => subscriber.unsubscribe()],
    redisClients: [publisher, subscriber],
    pgPool: { end: closeDb },
  });
}

main().catch((err) => {
  console.error('[ai] fatal error during startup:', err);
  process.exit(1);
});
