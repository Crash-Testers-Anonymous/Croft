/**
 * The parts of one event's handling, so a failure in one is tried again without repeating the
 * others, and what must not happen twice never does. The rules, and which handler uses what, are in
 * docs/redis-streams-migration.md section 4. consumeEventsGroup (redis-bus.ts) runs them.
 */

/** 'given-up': it goes to the dead-letter stream and never runs again. */
export type PartResult = 'done' | 'retry' | 'given-up';

export interface PartOptions {
  /** On a later delivery the part is given up when the event is older than this. */
  maxAgeMs?: number;
  /** A reason not to start this part any more, if there is one. */
  outdated?: string | null;
  /** The part is given up without having run now: `why`, and whether a crash cut it off before. */
  onNotStarted?: (why: string, cutOff: boolean) => Promise<unknown>;
}

/** Start every part before the handler returns, or let it wait for the code that starts them. */
export interface EventParts {
  /** This is not the first delivery, so newer events may have been handled before this one. */
  readonly late: boolean;
  /** An earlier delivery of this event has started its handler. */
  readonly redelivered: boolean;
  /** A part that may run again. Never rejects. */
  safe(name: string, fn: () => Promise<unknown>, options?: PartOptions): Promise<PartResult>;
  /**
   * A part that must not happen twice. `fn` calls `begin` right before the first effect; an error
   * before that is retried, an error after it is not. Never rejects.
   */
  once(
    name: string,
    fn: (begin: () => void) => Promise<unknown>,
    options?: PartOptions,
  ): Promise<PartResult>;
}

/** What is kept between two deliveries. */
export interface PartState {
  done: string[];
  /** Given up, but not in the dead-letter stream yet: name and error. */
  dead: Record<string, string>;
  /** A delivery was cut off, so any `once` part not in `done` may be half done. Never cleared. */
  interrupted: boolean;
}

const CUT_OFF = 'the process stopped while this ran; it may be half done';
const messageOf = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** One delivery of one event. */
export class PartRun {
  readonly parts: EventParts;
  readonly state: PartState;
  /** Why the event must be delivered again; empty when it need not. */
  readonly retry: string[] = [];
  private readonly tasks: Promise<unknown>[] = [];

  /** `saved`: how earlier deliveries left it; null when none has started the handler. */
  constructor(
    saved: PartState | null,
    late: boolean,
    private readonly eventTime: string,
    private readonly onError: (part: string, err: unknown, willRetry: boolean) => void,
  ) {
    this.state = {
      done: [...(saved?.done ?? [])],
      dead: { ...saved?.dead },
      interrupted: saved?.interrupted ?? false,
    };
    this.parts = {
      late,
      redelivered: saved !== null,
      safe: (name, fn, options) => this.track(this.run(name, fn, () => false, false, options)),
      once: (name, fn, options) => {
        let begun = false;
        const begin = () => {
          begun = true;
        };
        return this.track(
          this.run(
            name,
            () => fn(begin),
            () => begun,
            this.state.interrupted,
            options,
          ),
        );
      },
    };
  }

  private ended(name: string): boolean {
    return this.state.done.includes(name) || name in this.state.dead;
  }

  private giveUp(name: string, err: unknown): 'given-up' {
    this.state.dead[name] = messageOf(err);
    this.onError(name, err, false);
    return 'given-up';
  }

  private whyNot(cutOff: boolean, { maxAgeMs, outdated }: PartOptions): string | null {
    if (cutOff) return CUT_OFF;
    if (outdated) return `not started: ${outdated}`;
    const age = Date.now() - Date.parse(this.eventTime);
    if (!this.parts.late || !maxAgeMs || !(age > maxAgeMs)) return null;
    return `not started: ${Math.round(age / 1000)} s after the event is too late`;
  }

  private track(task: Promise<PartResult>): Promise<PartResult> {
    this.tasks.push(task);
    return task;
  }

  private async run(
    name: string,
    fn: () => Promise<unknown>,
    begun: () => boolean,
    cutOff: boolean,
    options: PartOptions = {},
  ): Promise<PartResult> {
    if (this.ended(name)) return 'done';
    const why = this.whyNot(cutOff, options);
    if (why) {
      const result = this.giveUp(name, new Error(why));
      await options.onNotStarted?.(why, cutOff);
      return result;
    }
    try {
      await fn();
      this.state.done.push(name);
      return 'done';
    } catch (err) {
      if (begun()) return this.giveUp(name, err);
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
    late: false,
    redelivered: false,
    safe: run,
    once: (name, fn) => run(name, () => fn(() => {})),
  };
}
