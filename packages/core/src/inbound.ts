/**
 * Everything core does with one event of our own channels. Each part ends by itself, and what may
 * run twice is said per part: docs/redis-streams-migration.md section 4 has the table.
 */
import {
  createLogger,
  type EventParts,
  recordEventProcessing,
  type StreamEvent,
  setEventBacklogSize,
} from '@streamtool/shared';
import { handleChatFeatureEvent } from './chat-features.js';
import type { ConcurrencyLimiter } from './concurrency.js';
import { countChatLine } from './engine/chat-lines.js';
import { type ExecutorDeps, handleInboundEvent } from './executor.js';
import { publishFirstMessage } from './first-message.js';
import type { GameEffects } from './game-effects/engine.js';
import { isOvertaken, logInboundEvent } from './logging.js';
import * as repo from './repo.js';
import { startChatSessionIfNew } from './stream-session.js';
import type { TwitchToolsService } from './twitch-tools/index.js';
import { broadcastEvent } from './ws.js';

const log = createLogger('core');
const EVENT_BACKLOG_WARN_THRESHOLD = 200;

export interface InboundDeps {
  deps: ExecutorDeps;
  twitchTools: Pick<TwitchToolsService, 'onEvent'>;
  effectsEngine: Pick<GameEffects, 'receive'>;
  eventLimiter: ConcurrencyLimiter;
}

export function createInboundHandler({
  deps,
  twitchTools,
  effectsEngine,
  eventLimiter,
}: InboundDeps): (event: StreamEvent, parts: EventParts) => Promise<void> {
  const { db, publisher } = deps;

  return async function onInboundEvent(event, parts) {
    if (event.type === 'chat.command') {
      log.info('received chat.command event', {
        eventId: event.id,
        platform: event.platform,
        command: (event.data as { command?: unknown } | undefined)?.command,
        username: event.source.username,
      });
    }
    let sessionReady = true;
    if (event.type === 'stream.online') {
      // Clears the "who has chatted this stream" set when a new broadcast starts. Awaited so it
      // reads the sessions before logInboundEvent below opens this platform's own row; without it
      // that row waits for the next delivery too.
      const reset = await parts.safe('first-chatters', () => startChatSessionIfNew(db, publisher));
      sessionReady = reset === 'done';
    }
    if (
      event.type === 'stream.category_change' &&
      !isOvertaken('category', event, parts.redelivered)
    ) {
      // Backs game-aware counters (counter.increment/decrement's resetOnGameChange scoping,
      // see repo.ts's adjustCounter).
      const categoryName = (event.data as { categoryName?: unknown } | undefined)?.categoryName;
      void parts.safe('current-game', () =>
        repo.setVariable(
          db,
          'global',
          'current_game',
          typeof categoryName === 'string' ? categoryName : null,
        ),
      );
    }
    if (!parts.redelivered) {
      // In memory only, and done before anything below can fail.
      broadcastEvent(event);
      countChatLine(event);
    }
    // Not awaited, so chat is not held up by them; the event is acked when all have ended.
    void parts.safe('chat-features', () =>
      handleChatFeatureEvent(db, publisher, event, parts.redelivered),
    );
    void parts.safe('first-message', () => publishFirstMessage(publisher, event));
    void parts.safe('game-effects', () => effectsEngine.receive(event));
    const others = [
      twitchTools.onEvent(event, parts),
      sessionReady ? logInboundEvent(event, db, parts) : undefined,
    ];

    const handled = eventLimiter.run(async () => {
      try {
        await recordEventProcessing(event.platform, event.type, async () => {
          const loadedActions = await repo.loadEnabledEventActions(db);
          await handleInboundEvent(event, loadedActions, deps, parts);
        });
      } finally {
        setEventBacklogSize(eventLimiter.pending);
      }
    });
    setEventBacklogSize(eventLimiter.pending);
    if (eventLimiter.pending > 0 && eventLimiter.pending % EVENT_BACKLOG_WARN_THRESHOLD === 0) {
      log.warn('event handling backlog', { pending: eventLimiter.pending });
    }
    try {
      await handled;
    } finally {
      await Promise.all(others);
    }
  };
}
