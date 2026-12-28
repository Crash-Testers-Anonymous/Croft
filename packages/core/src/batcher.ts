/** A batch takes at most a fifth of the time, unless it takes so long that this rest is the longest. */
const REST_FACTOR = 4;
const MAX_REST_MS = 500;

/**
 * Work that piles up, done together: one run at a time, each with everything added since the one
 * before, and a rest in between. So it never takes more than one database connection from commands,
 * moderation and alerts, and an idle one starts at once.
 */
export class Batcher<T> {
  private waiting = new Map<string, T>();
  private next: Promise<void> | null = null;
  private last: Promise<unknown> = Promise.resolve();
  private restUntil = 0;

  constructor(
    private readonly work: (batch: Map<string, T>) => Promise<void>,
    /** Two items with the same key become one. */
    private readonly merge: (old: T, added: T) => T,
  ) {}

  get size(): number {
    return this.waiting.size;
  }

  /** `done` settles with the run this goes into; `first` when it is what started that run. */
  add(key: string, item: T): { first: boolean; done: Promise<void> } {
    this.keep(key, item);
    const first = !this.next;
    if (!this.next) {
      this.next = this.last.then(() => this.run());
      this.last = this.next.catch(() => {});
    }
    return { first, done: this.next };
  }

  /** Goes along with the next run, but does not start one. */
  keep(key: string, item: T): void {
    const old = this.waiting.get(key);
    this.waiting.set(key, old === undefined ? item : this.merge(old, item));
  }

  private rest(): number {
    return this.restUntil - performance.now();
  }

  private async run(): Promise<void> {
    // Until the clock says so: a timer may fire a millisecond or two before its time.
    for (let rest = this.rest(); rest > 0; rest = this.rest()) {
      await new Promise((done) => setTimeout(done, Math.ceil(rest)));
    }
    const batch = this.waiting;
    this.waiting = new Map();
    this.next = null;
    const from = performance.now();
    try {
      await this.work(batch);
    } finally {
      const now = performance.now();
      this.restUntil = now + Math.min((now - from) * REST_FACTOR, MAX_REST_MS);
    }
  }
}
