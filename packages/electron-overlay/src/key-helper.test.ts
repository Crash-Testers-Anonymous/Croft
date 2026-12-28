import { afterEach, describe, expect, it, vi } from 'vitest';
import { ALLOWED_KEYS, KeyHelper, linkUrl, MAX_HOLD_MS, readSteps } from './key-helper.js';
import { KEY_TABLES } from './key-presser.js';

// Not a normal import: the app is built on its own, without the shared package.
const shared = new URL('../../shared/src/game-keys.ts', import.meta.url).href;
const { ALLOWED_GAME_KEYS, MAX_KEY_HOLD_MS } = await import(shared);

class FakeSocket {
  static readonly OPEN = 1;
  readyState = 1;
  addEventListener() {}
  close() {}
  send() {}
}
vi.stubGlobal('WebSocket', FakeSocket);
afterEach(() => {
  vi.useRealTimers();
});

async function setup(front = true, failing: { down?: number; up?: number } = {}) {
  const log: string[] = [];
  const broken = { down: 0, up: 0, ...failing };
  let inFront = front;
  const helper = new KeyHelper({
    isInFront: async () => inFront,
    down: async (k) => {
      log.push(`down ${k}`);
      if (broken.down-- > 0) throw new Error('blocked');
    },
    up: async (k) => {
      if (broken.up-- > 0) throw new Error('blocked');
      log.push(`up ${k}`);
    },
    releaseAll: async () => void log.push('release all'),
  });
  await helper.start('http://localhost:4007', {
    token: 't',
    windowTitle: 'Celeste',
    keys: ['c', 'x'],
  });
  expect(log.splice(0)).toEqual(['release all']);
  const answers: Array<Record<string, unknown>> = [];
  const send = (m: Record<string, unknown>) => helper.handle(m, (a) => answers.push(a));
  const away = () => {
    inFront = false;
  };
  return { helper, log, answers, send, away };
}

describe('the list of keys', () => {
  it('is the same on both sides, and every key has a code on every system', () => {
    expect([...ALLOWED_KEYS]).toEqual([...ALLOWED_GAME_KEYS]);
    expect(MAX_HOLD_MS).toBe(MAX_KEY_HOLD_MS);
    for (const table of Object.values(KEY_TABLES)) {
      expect(Object.keys(table).sort()).toEqual([...ALLOWED_KEYS].sort());
      expect(new Set(Object.values(table)).size).toBe(ALLOWED_KEYS.length);
    }
  });
  it('has no key that makes shortcuts or sends text', () => {
    for (const key of ['enter', 'control', 'alt', 'meta', 'command', 'delete', 'f4']) {
      expect(ALLOWED_KEYS).not.toContain(key);
    }
  });
});

describe('readSteps', () => {
  it('refuses keys off the list, keys that are not ticked, and odd timing', () => {
    expect(readSteps([{ key: 'enter' }], ['enter'])).toMatch('never allowed');
    expect(readSteps([{ key: 'm' }], ['c'])).toMatch('not ticked');
    expect(readSteps([{ key: 'c', holdMs: 31_000 }], ['c'])).toMatch('timing');
    expect(readSteps([{ key: 'c', times: 1000 }], ['c'])).toMatch('timing');
    expect(readSteps([{ key: 'c', holdMs: 'x' }], ['c'])).toMatch('timing');
    expect(readSteps([], ['c'])).toMatch('no keys');
  });
});

describe('KeyHelper', () => {
  it('is off until it is started, and refuses to start half configured', async () => {
    const helper = new KeyHelper({
      isInFront: vi.fn(),
      down: vi.fn(),
      up: vi.fn(),
      releaseAll: vi.fn(),
    });
    expect(helper.on).toBe(false);
    const start = (s: object) =>
      helper.start('http://x', { token: 't', windowTitle: 'Game', keys: ['c'], ...s });
    await expect(start({ token: '' })).rejects.toThrow('token');
    await expect(start({ windowTitle: ' ' })).rejects.toThrow('window');
    await expect(start({ keys: [] })).rejects.toThrow('key');
    expect(helper.on).toBe(false);
  });
  it('presses and always lets go', async () => {
    const { log, answers, send } = await setup();
    const keys = [{ key: 'c', holdMs: 20, times: 2, gapMs: 20 }];
    await send({ type: 'keys', id: '1', request: 1, keys });
    expect(log).toEqual(['down c', 'up c', 'down c', 'up c']);
    expect(answers).toEqual([{ type: 'result', id: '1', ok: true }]);
  });
  it('does nothing when the game is not in front', async () => {
    const { log, answers, send } = await setup(false);
    await send({ type: 'keys', id: '1', request: 1, keys: [{ key: 'c' }] });
    expect(log).toEqual([]);
    expect(answers[0]).toMatchObject({ ok: false, touched: false });
  });
  it('stops a series when the streamer switches windows', async () => {
    const { log, send, away } = await setup();
    const keys = [{ key: 'c', holdMs: 40, times: 5, gapMs: 20 }];
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const pressing = send({ type: 'keys', id: '1', request: 1, keys });
    await vi.advanceTimersByTimeAsync(39);
    expect(log).toEqual(['down c']);
    away();
    await vi.advanceTimersByTimeAsync(1000);
    await pressing;
    expect(log).toEqual(['down c', 'up c']);
  });
  it.each(['stop message', 'switching off'])('lets go of a held key on %s', async (how) => {
    const { helper, log, send } = await setup();
    const keys = [{ key: 'x', holdMs: 20_000 }];
    const pressing = send({ type: 'keys', id: '1', request: 9, keys });
    await vi.waitFor(() => expect(log).toEqual(['down x']));
    if (how === 'stop message') await send({ type: 'stop', id: '2', request: 9 });
    else await helper.stop();
    await pressing;
    expect(log).toEqual(['down x', 'up x']);
  });
  it('lets go even when the press itself reports an error', async () => {
    const { log, answers, send } = await setup(true, { down: 1 });
    await send({ type: 'keys', id: '1', request: 1, keys: [{ key: 'c', holdMs: 20 }] });
    expect(log).toEqual(['down c', 'up c']);
    expect(answers[0]).toMatchObject({ ok: false, touched: true });
  });
  it('tries again when letting go fails, and switching off waits for it', async () => {
    const { helper, log, send } = await setup(true, { up: 3 });
    void send({ type: 'keys', id: '1', request: 1, keys: [{ key: 'x', holdMs: 20_000 }] });
    await vi.waitFor(() => expect(log).toEqual(['down x']));
    await helper.stop();
    expect(log).toEqual(['down x', 'up x']);
  });
  it('does not wait for ever for a key that cannot be released', async () => {
    const { helper, log, send } = await setup(true, { up: 1000 });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    void send({ type: 'keys', id: '1', request: 1, keys: [{ key: 'x', holdMs: 20_000 }] });
    await vi.advanceTimersByTimeAsync(0);
    expect(log).toEqual(['down x']);
    const stopped = vi.fn();
    void helper.stop().then(stopped);
    await vi.advanceTimersByTimeAsync(4000);
    expect(stopped).toHaveBeenCalled();
  });
  it('ignores everything once it is off', async () => {
    const { helper, log, answers, send } = await setup();
    await helper.stop();
    await send({ type: 'keys', id: '1', request: 1, keys: [{ key: 'c' }] });
    expect([log, answers]).toEqual([[], []]);
  });
});

it('builds the address from the overlays service URL', () => {
  expect(linkUrl('https://o.example/')).toBe('wss://o.example/overlays/game-link');
  expect(linkUrl('http://localhost:4007')).toBe('ws://localhost:4007/overlays/game-link');
});
