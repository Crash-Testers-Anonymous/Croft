/**
 * Everything core does with one event of our own channels. Each part ends by itself, and what may
 * run twice is said per part: docs/redis-streams-migration.md section 4 has the table.
 */
import {
  createLogger,
  type EventParts,
  intEnv,
  isSupport,
  recordEventProcessing,
  type StreamEvent,
  setEventBacklogSize,
  tally,
} from '@streamtool/shared';
import { chatStored, handleChatFeatureEvent } from './chat-features.js';
import type { ConcurrencyLimiter } from './concurrency.js';
import { countChatLine } from './engine/chat-lines.js';
import { categoryKey, eventTime, whyOutdated } from './event-order.js';
import { type ExecutorDeps, handleInboundEvent } from './executor.js';
import { publishFirstMessage } from './first-message.js';
import type { GameEffects } from './game-effects/engine.js';
import { logInboundEvent } from './logging.js';
import * as repo from './repo.js';
import type { StorageQueue } from './storage-queue.js';
import { startChatSessionIfNew } from './stream-session.js';
import type { TwitchToolsService } from './twitch-tools/index.js';
import { stopWriteBatcher } from './write-batcher.js';
import { broadcastEvent } from './ws.js';

const log = createLogger('core');
const EVENT_BACKLOG_WARN_THRESHOLD = 200;
/** A retried event this old no longer starts an action or a greeting: the moment has passed. */
const ACTION_MAX_AGE_MS = intEnv('CORE_ACTION_MAX_AGE_MS', 60_000);
/** Except for what somebody paid or acted for: late is better than not at all. */
const SUPPORT_MAX_AGE_MS = intEnv('CORE_SUPPORT_MAX_AGE_MS', 600_000);
/** Of the time a shutdown has (10 s), so that the last flush gets its turn. */
const STORE_ON_STOP_MS = 2_000;

const countLateLine = tally((lines) =>
  log.warn('chat lines came late and were not stored', { lines }),
);

/** On shutdown, after the last event: stores what is waiting, as far as the time allows. */
export async function finishStorage(
  storage: StorageQueue,
  maxMs = STORE_ON_STOP_MS,
): Promise<void> {
  const stored = Promise.all([storage.idle(), chatStored()]);
  await Promise.race([stored, new Promise((resolve) => setTimeout(resolve, maxMs).unref())]);
  storage.clear();
  await stopWriteBatcher();
}

export interface InboundDeps {
  deps: ExecutorDeps;
  twitchTools: Pick<TwitchToolsService, 'onEvent'>;
  effectsEngine: Pick<GameEffects, 'receive'>;
  eventLimiter: ConcurrencyLimiter;
  storage: StorageQueue;
}

export function createInboundHandler({
  deps,
  twitchTools,
  effectsEngine,
  eventLimiter,
  storage,
}: InboundDeps): (event: StreamEvent, parts: EventParts) => Promise<void> {
  const { db, publisher } = deps;
  // An online and the offline after it may be retried in one go: the second waits for the first.
  let sessions: Promise<unknown> = Promise.resolve();
  const inSessionOrder = (work: () => Promise<void>): Promise<void> => {
    const result = sessions.then(work);
    sessions = result.catch(() => {});
    return result;
  };

  return async function onInboundEvent(event, parts) {
    if (event.type === 'chat.command') {
      log.info('received chat.command event', {
        eventId: event.id,
        platform: event.platform,
        command: (event.data as { command?: unknown } | undefined)?.command,
        username: event.source.username,
      });
    }
    if (!parts.redelivered) {
      // In memory only, and done before anything below can fail.
      broadcastEvent(event);
      countChatLine(event);
    }

    let outdated: string | null = null;
    const changesSession = event.type === 'stream.online' || event.type === 'stream.offline';
    if (changesSession) {
      await inSessionOrder(async () => {
        outdated = parts.late ? await whyOutdated(db, event) : null;
        if (event.type === 'stream.online') {
          // Clears the "who has chatted this stream" set when a new broadcast starts. It reads the
          // sessions, so it comes before this platform's own row; without it that row waits for the
          // next delivery too.
          const reset = await parts.safe(
            'first-chatters',
            () => startChatSessionIfNew(db, publisher),
            { outdated },
          );
          if (reset === 'retry') return;
        }
        await logInboundEvent(event, db, parts, outdated);
      });
    } else if (parts.late) {
      outdated = await whyOutdated(db, event);
    }

    // Chat lines are stored next to the reader: they must not hold up commands, moderation or
    // alerts, and one that is lost, or comes late, is not stored at all.
    const isChat = event.type === 'chat.message' || event.type === 'chat.command';
    if (isChat && parts.late) countLateLine();
    else if (isChat) {
      void handleChatFeatureEvent(db, publisher, event);
      storage.add(() => logInboundEvent(event, db));
    }
    if (event.type === 'stream.category_change') {
      // Backs game-aware counters (counter.increment/decrement's resetOnGameChange scoping,
      // see repo.ts's adjustCounter).
      const categoryName = (event.data as { categoryName?: unknown } | undefined)?.categoryName;
      const game = typeof categoryName === 'string' ? categoryName : null;
      void parts.safe(
        'current-game',
        async () => {
          // Per platform for the order of late events; the shared one is the newest of them.
          await repo.setFromEvent(db, categoryKey(event.platform), game, eventTime(event));
          await repo.setFromEvent(db, 'current_game', game, eventTime(event));
        },
        { outdated },
      );
    }
    // Not awaited, so chat is not held up by them; the event is acked when all have ended.
    if (!isChat) {
      void parts.safe('chat-features', () =>
        handleChatFeatureEvent(db, publisher, event, parts.late),
      );
    }
    void parts.safe('first-message', () => publishFirstMessage(publisher, event), {
      maxAgeMs: ACTION_MAX_AGE_MS,
      outdated,
    });
    void parts.safe('game-effects', () => effectsEngine.receive(event));
    const others = [
      twitchTools.onEvent(event, parts, outdated),
      isChat || changesSession ? undefined : logInboundEvent(event, db, parts, outdated),
    ];

    const handled = eventLimiter.run(async () => {
      try {
        await recordEventProcessing(event.platform, event.type, async () => {
          const loadedActions = await repo.loadEnabledEventActions(db);
          await handleInboundEvent(event, loadedActions, deps, parts, {
            maxAgeMs: isSupport(event) ? SUPPORT_MAX_AGE_MS : ACTION_MAX_AGE_MS,
            outdated,
          });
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
