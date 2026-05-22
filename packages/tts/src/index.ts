import { createServer } from 'node:http';
import { createDb } from '@streamtool/db';
import { ensureAudioDirs } from './audio.js';
import { subscribeToChatMessages } from './chat-tts.js';
import { subscribeToCommands } from './commands.js';
import { createHttpApp } from './http.js';
import { createAudioResolver } from './playback.js';
import { PlaybackQueue, type QueueState } from './queue.js';
import { createRedisClients, publishQueueUpdate } from './redis.js';
import { recordHistory } from './repo.js';

const PORT = Number(process.env.PORT ?? 4005);

async function main() {
  await ensureAudioDirs();

  const db = createDb();
  const { publisher, subscriber } = createRedisClients();

  const queue = new PlaybackQueue({
    resolveAudio: createAudioResolver(db, publisher),
    onHistory: (item) => {
      void recordHistory(db, item.type, item.payload).catch((err) =>
        console.error('[tts] failed to record queue history:', err),
      );
    },
    onUpdate: (state: QueueState) => {
      void publishQueueUpdate(publisher, state).catch((err) =>
        console.error('[tts] failed to publish queue update:', err),
      );
    },
    onError: (item, err) => {
      console.error(`[tts] failed to resolve audio for ${item.type} item ${item.id}:`, err);
    },
  });

  subscribeToCommands(subscriber, queue);
  subscribeToChatMessages(subscriber, db, queue);

  const app = createHttpApp({ db, queue });
  const server = createServer(app);
  server.listen(PORT, () => {
    console.log(`[tts] listening on :${PORT}`);
  });

  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    process.on(signal, () => {
      publisher.disconnect();
      subscriber.disconnect();
      server.close(() => process.exit(0));
    });
  }
}

main().catch((err) => {
  console.error('[tts] fatal error during startup:', err);
  process.exit(1);
});
