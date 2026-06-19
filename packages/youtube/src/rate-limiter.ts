/**
 * Token-bucket queue for outbound chat.send — YouTube Live Chat's send rate
 * is undocumented but empirically ~1 message per 2-3s per account. Same
 * pattern as the Twitch connector's outbound rate limiting.
 */
import { createLogger } from '@streamtool/shared';
import { CHAT_SEND_BUCKET_CAPACITY, CHAT_SEND_MIN_INTERVAL_MS } from './config.js';

const log = createLogger('youtube');

export class ChatSendLimiter {
  private tokens: number;
  private readonly queue: Array<() => Promise<void>> = [];
  private draining = false;

  constructor(
    private readonly capacity = CHAT_SEND_BUCKET_CAPACITY,
    private readonly refillIntervalMs = CHAT_SEND_MIN_INTERVAL_MS,
  ) {
    this.tokens = capacity;
    setInterval(() => {
      this.tokens = Math.min(this.capacity, this.tokens + 1);
      this.drain();
    }, this.refillIntervalMs).unref();
  }

  enqueue(job: () => Promise<void>): void {
    this.queue.push(job);
    this.drain();
  }

  private drain(): void {
    if (this.draining) return;
    this.draining = true;
    void (async () => {
      while (this.tokens > 0 && this.queue.length > 0) {
        const job = this.queue.shift();
        if (!job) break;
        this.tokens -= 1;
        try {
          await job();
        } catch (err) {
          // Message only — see poller.ts for why the raw Gaxios error object
          // (which embeds the outbound request's Authorization header) must
          // never be logged.
          log.error('chat.send job failed', { error: err instanceof Error ? err.message : err });
        }
      }
      this.draining = false;
    })();
  }
}
