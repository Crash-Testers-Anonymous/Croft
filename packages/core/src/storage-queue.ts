/**
 * Storing chat lines (log, presence) next to the event reader: one at a time, so it never takes more
 * than one database connection from commands, moderation and alerts, and bounded, so a raid cannot
 * fill the memory. When it is full the oldest work is dropped: an old chat line may be lost.
 */
import { createLogger, tally } from '@streamtool/shared';

const log = createLogger('core').child({ module: 'storage-queue' });

export class StorageQueue {
  private waiting: (() => Promise<void>)[] = [];
  private working: Promise<void> | null = null;
  private readonly countDropped = tally((dropped) =>
    log.warn('storage cannot keep up, dropped the oldest chat lines', { dropped }),
  );

  private lastError: unknown;
  private readonly countFailed = tally((failed) =>
    log.error('chat lines could not be stored', { failed, error: this.lastError }),
  );

  constructor(private readonly limit = 2000) {}

  /** Work that fails is lost, counted in the log, and holds up nothing after it. */
  add(work: () => Promise<void>): void {
    this.waiting.push(work);
    if (this.waiting.length > this.limit) {
      this.waiting.shift();
      this.countDropped();
    }
    this.working ??= this.run();
  }

  get size(): number {
    return this.waiting.length;
  }

  /** Resolves when everything added so far is stored. */
  async idle(): Promise<void> {
    await this.working;
  }

  /** Gives up what is still waiting. */
  clear(): void {
    if (this.waiting.length > 0) {
      log.warn('stopped before every chat line was stored', { dropped: this.waiting.length });
    }
    this.waiting = [];
  }

  private async run(): Promise<void> {
    for (let work = this.waiting.shift(); work; work = this.waiting.shift()) {
      try {
        await work();
      } catch (err) {
        this.lastError = err;
        this.countFailed();
      }
    }
    this.working = null;
  }
}
