/**
 * Key press helper for game effects (docs/develop/game-mod-protocol.md): connects to Croft and presses keys
 * for games without a console or a mod.
 *
 * It trusts nothing it receives. Only keys on the fixed list below that the streamer also ticked are
 * pressed, only while the window they named is in front, and never longer than MAX_HOLD_MS. It is
 * off after every start of the app.
 */
import type { KeyPresser } from './key-presser.js';

/** Same list as packages/shared/src/game-keys.ts (key-helper.test.ts compares them). It is written
 * out here because this side must not take the list from the server. */
export const ALLOWED_KEYS: readonly string[] = [
  ...'abcdefghijklmnopqrstuvwxyz',
  ...'0123456789',
  'space',
  'shift',
  'tab',
  'escape',
  'up',
  'down',
  'left',
  'right',
];
export const MAX_HOLD_MS = 30_000;
const MAX_TIMES = 20;
const RECONNECT_MS = 5000;
const RELEASE_TRIES = 5;
const RELEASE_PAUSE_MS = 150;
/** How long switching off waits for the keys to come up. */
const STOP_LIMIT_MS = 3000;

export interface KeySettings {
  token: string;
  /** Part of the title of the game's window. */
  windowTitle: string;
  /** Subset of ALLOWED_KEYS the streamer ticked. */
  keys: string[];
}

export interface KeyStep {
  key: string;
  holdMs: number;
  times: number;
  gapMs: number;
}

/** Reads the steps of a message, or says why not. */
export function readSteps(raw: unknown, allowed: readonly string[]): KeyStep[] | string {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 10) return 'no keys given';
  const steps: KeyStep[] = [];
  for (const item of raw as Array<Record<string, unknown>>) {
    const key = String(item?.key);
    if (!ALLOWED_KEYS.includes(key)) return `the key "${key.slice(0, 20)}" is never allowed`;
    if (!allowed.includes(key)) return `the key "${key}" is not ticked in the helper`;
    const holdMs = Number(item.holdMs ?? 100);
    const times = Number(item.times ?? 1);
    const gapMs = Number(item.gapMs ?? 100);
    const fine =
      holdMs >= 20 &&
      holdMs <= MAX_HOLD_MS &&
      Number.isInteger(times) &&
      times >= 1 &&
      times <= MAX_TIMES &&
      gapMs >= 20 &&
      gapMs <= 5000;
    if (!fine) return 'the timing is not allowed';
    steps.push({ key, holdMs, times, gapMs });
  }
  return steps;
}

/** ws(s)://<overlays service>/overlays/game-link */
export function linkUrl(baseUrl: string): string {
  const url = new URL('/overlays/game-link', baseUrl);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  return url.toString();
}

type Say = (message: Record<string, unknown>) => void;

export class KeyHelper {
  private socket: WebSocket | null = null;
  private retry: ReturnType<typeof setTimeout> | null = null;
  private settings: KeySettings | null = null;
  private url = '';
  /** Running presses by request; aborting one lets go of its key. */
  private readonly running = new Map<number, AbortController>();
  private readonly pressing = new Set<Promise<void>>();
  status = 'off';

  constructor(
    private readonly presser: KeyPresser,
    private readonly onStatus: () => void = () => {},
  ) {}

  get on(): boolean {
    return this.settings !== null;
  }

  async start(baseUrl: string, settings: KeySettings): Promise<void> {
    await this.stop();
    if (!settings.token) throw new Error('Paste the token from the Game Effects page first.');
    if (settings.windowTitle.trim().length < 3) {
      throw new Error('Fill in part of the title of the game window (3 letters or more).');
    }
    if (settings.keys.length === 0) throw new Error('Tick at least one key.');
    // Whatever an earlier run or a crash may have left pressed.
    await this.presser.releaseAll();
    this.settings = settings;
    this.url = linkUrl(baseUrl);
    this.connect();
  }

  /** Resolves when every key is up again, or after STOP_LIMIT_MS. */
  async stop(): Promise<void> {
    this.settings = null;
    if (this.retry) clearTimeout(this.retry);
    this.retry = null;
    this.letGo();
    this.socket?.close();
    this.socket = null;
    this.setStatus('off');
    let timer: ReturnType<typeof setTimeout> | undefined;
    const limit = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, STOP_LIMIT_MS);
    });
    await Promise.race([Promise.allSettled(this.pressing), limit]);
    clearTimeout(timer);
  }

  /** A key that stays down is the worst that can happen here, so this does not give up at once. */
  private async release(key: string): Promise<void> {
    for (let i = 1; ; i++) {
      try {
        return await this.presser.up(key);
      } catch (err) {
        if (i === RELEASE_TRIES) throw err;
        await new Promise((resolve) => setTimeout(resolve, RELEASE_PAUSE_MS));
      }
    }
  }

  private setStatus(status: string): void {
    this.status = status;
    this.onStatus();
  }

  private letGo(): void {
    for (const controller of this.running.values()) controller.abort();
    this.running.clear();
  }

  private connect(): void {
    const { settings } = this;
    if (!settings) return;
    this.setStatus('connecting');
    const socket = new WebSocket(this.url);
    this.socket = socket;
    const say: Say = (message) => {
      if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
    };
    socket.addEventListener('open', () =>
      say({ type: 'hello', protocol: 1, token: settings.token, name: 'Key press helper' }),
    );
    socket.addEventListener('message', (event) => {
      try {
        void this.handle(JSON.parse(String(event.data)), say);
      } catch {
        // not for us
      }
    });
    socket.addEventListener('close', (event) => {
      if (this.socket !== socket) return;
      this.letGo();
      if (!this.settings) return;
      this.setStatus(
        event.reason ? `not connected: ${event.reason}` : 'not connected, trying again',
      );
      this.retry = setTimeout(() => this.connect(), RECONNECT_MS);
    });
  }

  handle(message: Record<string, unknown>, say: Say): Promise<void> {
    const work = this.carryOut(message, say).finally(() => this.pressing.delete(work));
    this.pressing.add(work);
    return work;
  }

  private async carryOut(message: Record<string, unknown>, say: Say): Promise<void> {
    const { id, type } = message;
    const { settings } = this;
    if (type === 'welcome') return this.setStatus('connected');
    if (typeof id !== 'string' || !settings) return;
    const answer = (error?: string, touched = false) =>
      say({ type: 'result', id, ok: !error, ...(error ? { error, touched } : {}) });
    const request = Number(message.request);

    if (type === 'check') return answer();
    if (type === 'stop') {
      this.running.get(request)?.abort();
      this.running.delete(request);
      return answer();
    }
    if (type !== 'keys') return answer('the helper can only press keys');
    const steps = readSteps(message.keys, settings.keys);
    if (typeof steps === 'string') return answer(steps);
    if (!(await this.presser.isInFront(settings.windowTitle))) {
      return answer('the game window is not in front');
    }
    const controller = new AbortController();
    this.running.set(request, controller);
    // Answer once the first key is down; holding it can take as long as the effect.
    let answered = false;
    try {
      for (const step of steps) {
        for (let i = 0; i < step.times && !controller.signal.aborted; i++) {
          if (i > 0) await pause(step.gapMs, controller.signal);
          if (controller.signal.aborted) break;
          // Asked again for every press: the streamer may have switched windows.
          if (!(await this.presser.isInFront(settings.windowTitle))) break;
          try {
            // Inside the try: a press that reports an error may still have happened.
            await this.presser.down(step.key);
            if (!answered) answer();
            answered = true;
            await pause(step.holdMs, controller.signal);
          } finally {
            await this.release(step.key);
          }
        }
      }
      if (!answered) answer('the game window is not in front');
    } catch (err) {
      if (!answered) answer((err as Error).message, true);
      this.setStatus(`could not press a key: ${(err as Error).message}`);
    } finally {
      if (this.running.get(request) === controller) this.running.delete(request);
    }
  }
}

function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const timer = setTimeout(resolve, ms);
    signal.addEventListener('abort', () => {
      clearTimeout(timer);
      resolve();
    });
  });
}
