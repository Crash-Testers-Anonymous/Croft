/**
 * Storing chat lines (log, presence) next to the event reader: one at a time, so it never takes more
 * than one database connection from commands, moderation and alerts, and bounded, so a raid cannot
 * fill the memory. When it is full the oldest work is dropped: an old chat line may be lost.
 */
import { createLogger } from '@streamtool/shared';

const log = createLogger('core').child({ module: 'storage-queue' });
const WARN_EVERY_MS = 10_000;

export class StorageQueue {
  private waiting: (() => Promise<void>)[] = [];
  private working: Promise<void> | null = null;
  private dropped = 0;
  private warnedAt = 0;

  constructor(private readonly limit = 2000) {}

  /** `work` must not reject. */
  add(work: () => Promise<void>): void {
    this.waiting.push(work);
    if (this.waiting.length > this.limit) {
      this.waiting.shift();
      this.dropped++;
      if (Date.now() - this.warnedAt > WARN_EVERY_MS) {
        this.warnedAt = Date.now();
        log.warn('storage cannot keep up, dropped the oldest chat lines', {
          dropped: this.dropped,
        });
        this.dropped = 0;
      }
    }
    this.working ??= this.run();
  }

  get size(): number {
    return this.waiting.length;
  }

  /** Resolves when everything added so far is stored (shutdown, tests). */
  async idle(): Promise<void> {
    await this.working;
  }

  private async run(): Promise<void> {
    for (let work = this.waiting.shift(); work; work = this.waiting.shift()) await work();
    this.working = null;
  }
}
