import { createServer } from 'node:http';
import { closeDb, createDb, endSongRequests, waitForSchema } from '@streamtool/db';
import {
  createLogger,
  initOtel,
  initPyroscope,
  recordTtsPlaybackFailure,
  registerGracefulShutdown,
  setTtsQueueDepth,
} from '@streamtool/shared';
import { ensureAudioDirs, sweepOrphanedCacheFiles } from './audio.js';
import { startChatTtsConsumer } from './chat-tts.js';
import { subscribeToCommands } from './commands.js';
import { createHttpApp } from './http.js';
import { startPauseGatePolling } from './pause-gate.js';
import { createAudioResolver } from './playback.js';
import { PlaybackQueue, type QueueItem, type QueueState } from './queue.js';
import {
  createRedisClient,
  createRedisClients,
  publishQueueUpdate,
  toQueueSummary,
} from './redis.js';
import { isRemoved, startRemovedViewersPolling } from './removed-viewers.js';
import { recordHistory } from './repo.js';
import { tellRefunds } from './song-refunds.js';

const log = createLogger('tts');
const PORT = Number(process.env.PORT ?? 4005);
/** Caps how often the full queue state is turned into a Redis publish — a raid enqueuing hundreds of chat TTS items per second shouldn't turn into hundreds of publishes per second. */
const QUEUE_UPDATE_THROTTLE_MS = 250;
/** On SIGTERM, how long to wait for the currently-playing/resolving queue item to finish before
 * giving up and exiting anyway. Long enough to cover the vast majority of chat TTS/SFX items
 * (most finish in a few seconds), short enough that a stuck synth call or a maxDurationMs-capped
 * 2-minute item doesn't turn a rolling deploy into a hung pod — registerGracefulShutdown's own
 * deadline below is padded past this so the drain wait isn't cut off by the outer deadline first. */
const SHUTDOWN_QUEUE_DRAIN_TIMEOUT_MS = 20_000;
/** Outer hard deadline for the whole shutdown sequence (server drain, queue drain, Redis/PG
 * close) — padded a few seconds past SHUTDOWN_QUEUE_DRAIN_TIMEOUT_MS so the queue-drain wait
 * itself is what times out, not this outer one cutting it off early. */
const SHUTDOWN_DEADLINE_MS = SHUTDOWN_QUEUE_DRAIN_TIMEOUT_MS + 5_000;

/** Leading-edge-immediate, trailing-edge-coalesced throttle: the first call in a burst publishes right away, later calls within the window collapse into one publish of the latest state. */
function throttle<T>(fn: (arg: T) => void, intervalMs: number): (arg: T) => void {
  let last = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let pendingArg: T | null = null;
  return (arg: T) => {
    const now = Date.now();
    if (now - last >= intervalMs) {
      last = now;
      fn(arg);
      return;
    }
    pendingArg = arg;
    if (!timer) {
      timer = setTimeout(
        () => {
          timer = null;
          last = Date.now();
          if (pendingArg !== null) fn(pendingArg);
          pendingArg = null;
        },
        intervalMs - (now - last),
      );
    }
  };
}

async function main() {
  await initOtel('tts');
  await initPyroscope('tts');
  await ensureAudioDirs();
  await sweepOrphanedCacheFiles();

  const db = createDb();
  await waitForSchema(db);
  const { publisher, subscriber } = createRedisClients();
  // Dedicated connection for the chat-TTS events consumer-group loop — XREADGROUP's BLOCK
  // occupies whichever connection it's issued on for up to that loop's own blockMs at a time, so
  // it can't share `subscriber` (already in pub/sub mode for subscribeToCommands, which ioredis
  // restricts to (P)SUBSCRIBE/(P)UNSUBSCRIBE only) or `publisher`. Same reasoning as core's own
  // eventsConsumerRedis in packages/core/src/index.ts.
  const chatTtsEventsRedis = createRedisClient();

  const throttledPublish = throttle((summary: ReturnType<typeof toQueueSummary>) => {
    void publishQueueUpdate(publisher, summary).catch((err) =>
      log.error('failed to publish queue update', { error: err }),
    );
  }, QUEUE_UPDATE_THROTTLE_MS);

  // Song requests stay on the public list until they are played or given up on.
  const endSong = (item: QueueItem, status: 'played' | 'rejected') => {
    const id = item.payload.songRequestId;
    if (!Number.isInteger(id)) return;
    endSongRequests(db, status, id as number)
      // Somebody removed from everything gets the points, but no chat message.
      .then((refunds) => (isRemoved(item.payload) ? undefined : tellRefunds(publisher, refunds)))
      .catch((err) =>
        log.error('could not update a song request', { itemId: item.id, error: err }),
      );
  };
  await tellRefunds(publisher, await endSongRequests(db, 'rejected'));

  const queue = new PlaybackQueue({
    resolveAudio: createAudioResolver(db, publisher),
    onHistory: (item) => {
      endSong(item, 'played');
      void recordHistory(db, item.type, item.payload).catch((err) =>
        log.error('failed to record queue history', { itemId: item.id, error: err }),
      );
    },
    onUpdate: (state: QueueState) => {
      setTtsQueueDepth(state.pending.length);
      throttledPublish(toQueueSummary(state));
    },
    onRemoved: (item) => endSong(item, 'rejected'),
    onError: (item, err) => {
      endSong(item, 'rejected');
      recordTtsPlaybackFailure(item.type);
      log.error('failed to resolve audio for queue item', {
        itemType: item.type,
        itemId: item.id,
        error: err,
      });
    },
    onDropped: (item) => {
      endSong(item, 'rejected');
      log.warn('queue full — dropped item', {
        itemType: item.type,
        itemId: item.id,
        priority: item.priority,
      });
    },
  });

  subscribeToCommands(subscriber, queue);
  const pauseGateTimer = startPauseGatePolling(db, queue);
  const removedViewersTimer = startRemovedViewersPolling(db);
  const chatTtsConsumer = startChatTtsConsumer(chatTtsEventsRedis, db, queue);
  chatTtsConsumer.done.catch((err) => {
    log.error('chat TTS events consumer group loop failed unrecoverably', { error: err });
    process.exit(1);
  });

  const app = createHttpApp({ db, queue, redisPublisher: publisher });
  const server = createServer(app);
  server.listen(PORT, () => {
    log.info(`listening on :${PORT}`, { port: PORT });
  });

  registerGracefulShutdown({
    serviceName: 'tts',
    server,
    // Stops taking new commands/chat-TTS requests off Redis immediately, then waits (up to
    // SHUTDOWN_QUEUE_DRAIN_TIMEOUT_MS) for whatever's currently playing/being synthesized to
    // finish before the process exits — otherwise a stream already mid-playback gets cut off
    // mid-shutdown. Only the in-flight item is drained, not the rest of the pending backlog:
    // that's queued audio, not an active stream, and letting it play out could take arbitrarily
    // long on a busy raid.
    onStop: [
      () => subscriber.unsubscribe(),
      () => clearInterval(pauseGateTimer),
      () => clearInterval(removedViewersTimer),
      async () => {
        chatTtsConsumer.stop();
        // already logged by the .catch() above if it rejected
        await chatTtsConsumer.done.catch(() => {});
      },
      () =>
        Promise.race([
          queue.waitForIdle(),
          new Promise<void>((resolve) => {
            const timer = setTimeout(() => {
              log.warn('queue still draining — giving up and shutting down anyway', {
                drainTimeoutMs: SHUTDOWN_QUEUE_DRAIN_TIMEOUT_MS,
              });
              resolve();
            }, SHUTDOWN_QUEUE_DRAIN_TIMEOUT_MS);
            timer.unref();
          }),
        ]),
    ],
    redisClients: [publisher, subscriber, chatTtsEventsRedis],
    pgPool: { end: closeDb },
    deadlineMs: SHUTDOWN_DEADLINE_MS,
  });
}

main().catch((err) => {
  log.error('fatal error during startup', { error: err });
  process.exit(1);
});
