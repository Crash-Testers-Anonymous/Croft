const all = new Set<Cached<unknown>>();

/**
 * A value from the database that every chat line needs, kept for a few seconds: that long a change
 * made elsewhere (the dashboard writes its own) can take. Whoever writes it here calls `clear`.
 * Everybody who asks while it is being read waits for that one read.
 */
export class Cached<T> {
  private kept: { value: Promise<T>; until: number } | null = null;

  constructor(private readonly keepMs = 5_000) {
    all.add(this);
  }

  get(read: () => Promise<T>): Promise<T> {
    if (this.kept && Date.now() < this.kept.until) return this.kept.value;
    const kept = { value: read(), until: Date.now() + this.keepMs };
    this.kept = kept;
    kept.value.catch(() => {
      if (this.kept === kept) this.kept = null;
    });
    return kept.value;
  }

  /** The next `get` reads again, also when a read is under way: that one may have missed the change. */
  clear(): void {
    this.kept = null;
  }
}

/** For tests, which empty the database between them. */
export function clearAllCached(): void {
  for (const cached of all) cached.clear();
}
