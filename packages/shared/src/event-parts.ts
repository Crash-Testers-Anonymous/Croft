/**
 * The parts of one event's handling, so a failure in one is tried again without repeating the
 * others, and what must not happen twice never does. The rules, and which handler uses what, are in
 * docs/redis-streams-migration.md section 4. consumeEventsGroup (redis-bus.ts) runs them.
 */

/** `interrupted`: given up now, because the process died in an earlier delivery. */
export type PartResult = 'done' | 'retry' | 'given-up' | 'interrupted';

/** Start every part before the handler returns, or let it wait for the code that starts them. */
export interface EventParts {
  /** An earlier delivery of this event has already started. */
  readonly redelivered: boolean;
  /** A part that may run again. Never rejects. */
  safe(name: string, fn: () => Promise<unknown>): Promise<PartResult>;
  /**
   * A part that must not happen twice. `fn` calls `begin` right before the first effect; an error
   * before that is retried, an error after it is not. Never rejects.
   */
  once(name: string, fn: (begin: () => void) => Promise<unknown>): Promise<PartResult>;
}

/** What is kept between two deliveries. */
export interface PartState {
  done: string[];
  /** Given up, but not in the dead-letter stream yet: name and error. */
  dead: Record<string, string>;
}

const messageOf = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** One delivery of one event. */
export class PartRun {
  readonly parts: EventParts;
  readonly state: PartState;
  /** Why the event must be delivered again; empty when it need not. */
  readonly retry: string[] = [];
  private readonly tasks: Promise<unknown>[] = [];

  /** `interrupted`: an earlier delivery started and never reported how it ended. */
  constructor(
    saved: PartState | null,
    redelivered: boolean,
    private readonly interrupted: boolean,
    private readonly onError: (part: string, err: unknown, willRetry: boolean) => void,
  ) {
    this.state = { done: [...(saved?.done ?? [])], dead: { ...saved?.dead } };
    this.parts = {
      redelivered,
      safe: (name, fn) => this.track(this.run(name, fn, () => false)),
      once: (name, fn) => {
        let begun = false;
        const begin = () => {
          begun = true;
        };
        if (this.interrupted && !this.ended(name)) {
          this.giveUp(name, new Error('the process stopped while this ran; it may be half done'));
          return Promise.resolve('interrupted');
        }
        return this.track(
          this.run(
            name,
            () => fn(begin),
            () => begun,
          ),
        );
      },
    };
  }

  private ended(name: string): boolean {
    return this.state.done.includes(name) || name in this.state.dead;
  }

  private giveUp(name: string, err: unknown): void {
    this.state.dead[name] = messageOf(err);
    this.onError(name, err, false);
  }

  private track(task: Promise<PartResult>): Promise<PartResult> {
    this.tasks.push(task);
    return task;
  }

  private async run(
    name: string,
    fn: () => Promise<unknown>,
    begun: () => boolean,
  ): Promise<PartResult> {
    if (this.ended(name)) return 'done';
    try {
      await fn();
      this.state.done.push(name);
      return 'done';
    } catch (err) {
      if (begun()) {
        this.giveUp(name, err);
        return 'given-up';
      }
      this.retry.push(`${name}: ${messageOf(err)}`);
      this.onError(name, err, true);
      return 'retry';
    }
  }

  /** Runs the handler and everything it started. */
  async handle(handler: (parts: EventParts) => Promise<void>): Promise<void> {
    try {
      await handler(this.parts);
    } catch (err) {
      this.retry.push(messageOf(err));
      this.onError('handler', err, true);
    }
    // The ones it did not wait for.
    await Promise.all(this.tasks);
  }
}

/** For callers outside an event reader: every part just runs. Errors go to `onError` or the caller. */
export function directParts(onError?: (name: string, err: unknown) => void): EventParts {
  const run = async (name: string, fn: () => Promise<unknown>): Promise<PartResult> => {
    try {
      await fn();
      return 'done';
    } catch (err) {
      if (!onError) throw err;
      onError(name, err);
      return 'given-up';
    }
  };
  return {
    redelivered: false,
    safe: run,
    once: (name, fn) => run(name, () => fn(() => {})),
  };
}
