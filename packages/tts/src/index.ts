import { createServer } from 'node:http';
import { closeDb, createDb } from '@streamtool/db';
import { registerGracefulShutdown } from '@streamtool/shared';
import { ensureAudioDirs, sweepOrphanedCacheFiles } from './audio.js';
import { subscribeToChatMessages } from './chat-tts.js';
import { subscribeToCommands } from './commands.js';
import { createHttpApp } from './http.js';
import { createAudioResolver } from './playback.js';
import { PlaybackQueue, type QueueState } from './queue.js';
import { createRedisClients, publishQueueUpdate, toQueueSummary } from './redis.js';
import { recordHistory } from './repo.js';

const PORT = Number(process.env.PORT ?? 4005);
/** Caps how often the full queue state is turned into a Redis publish — a raid enqueuing hundreds of chat TTS items per second shouldn't turn into hundreds of publishes per second. */
const QUEUE_UPDATE_THROTTLE_MS = 250;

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
  await ensureAudioDirs();
  await sweepOrphanedCacheFiles();

  const db = createDb();
  const { publisher, subscriber } = createRedisClients();

  const throttledPublish = throttle((summary: ReturnType<typeof toQueueSummary>) => {
    void publishQueueUpdate(publisher, summary).catch((err) =>
      console.error('[tts] failed to publish queue update:', err),
    );
  }, QUEUE_UPDATE_THROTTLE_MS);

  const queue = new PlaybackQueue({
    resolveAudio: createAudioResolver(db, publisher),
    onHistory: (item) => {
      void recordHistory(db, item.type, item.payload).catch((err) =>
        console.error('[tts] failed to record queue history:', err),
      );
    },
    onUpdate: (state: QueueState) => {
      throttledPublish(toQueueSummary(state));
    },
    onError: (item, err) => {
      console.error(`[tts] failed to resolve audio for ${item.type} item ${item.id}:`, err);
    },
    onDropped: (item) => {
      console.warn(`[tts] queue full — dropped ${item.type} item ${item.id} (${item.priority})`);
    },
  });

  subscribeToCommands(subscriber, queue);
  subscribeToChatMessages(subscriber, db, queue);

  const app = createHttpApp({ db, queue, redisPublisher: publisher });
  const server = createServer(app);
  server.listen(PORT, () => {
    console.log(`[tts] listening on :${PORT}`);
  });

  registerGracefulShutdown({
    serviceName: 'tts',
    server,
    // Stops taking new commands/chat-TTS requests off Redis before the in-flight HTTP requests
    // (queue reads, uploads) finish draining below — currently-playing/queued audio items are
    // not force-drained, since letting the queue play out mid-shutdown isn't worth the extra
    // complexity here, unlike core's action-execution backlog.
    onStop: [() => subscriber.unsubscribe()],
    redisClients: [publisher, subscriber],
    pgPool: { end: closeDb },
  });
}

main().catch((err) => {
  console.error('[tts] fatal error during startup:', err);
  process.exit(1);
});
