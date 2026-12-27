import { createHash, randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Database } from '@streamtool/db';
import type { GameOp, OutboundCommand } from '@streamtool/shared';
import type { Redis } from 'ioredis';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import { GameLinks, linkMessage, readModEffects } from './game-link.js';

const TOKEN = randomUUID();
const game = {
  id: 7,
  name: 'My game',
  connector: 'mod',
  linkTokenHash: createHash('sha256').update(TOKEN).digest('hex'),
};
let server: Server;
let links: GameLinks;
let data: Map<string, string>;
let url: string;
let found: unknown[];

beforeEach(async () => {
  data = new Map();
  found = [game];
  const redis = {
    set: async (k: string, v: string, ...args: unknown[]) => {
      if (args.includes('NX') && data.has(k)) return null;
      data.set(k, v);
      return 'OK';
    },
    del: async (k: string) => data.delete(k),
    publish: async () => 1,
  } as unknown as Redis;
  const db = { select: () => ({ from: () => ({ where: async () => found }) }) };
  links = new GameLinks(db as unknown as Database, redis);
  server = createServer();
  links.attach(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  url = `ws://127.0.0.1:${(server.address() as AddressInfo).port}/overlays/game-link`;
});
afterEach(() => {
  links.stop();
  server.close();
});

async function open(hello: object, onMessage: (m: Record<string, unknown>, ws: WebSocket) => void) {
  const ws = new WebSocket(url);
  const closed = new Promise<number>((resolve) => ws.on('close', resolve));
  ws.on('open', () => ws.send(JSON.stringify(hello)));
  const welcome = new Promise<void>((resolve) =>
    ws.on('message', (raw) => {
      const m = JSON.parse(raw.toString());
      if (m.type === 'welcome') resolve();
      else onMessage(m, ws);
    }),
  );
  return { ws, closed, welcome };
}
const hello = { type: 'hello', protocol: 1, token: TOKEN, name: 'test mod' };
const command = (over: Partial<GameOp> = {}): OutboundCommand => ({
  target: 'overlays',
  type: 'game.op',
  payload: {
    opId: 'op1',
    phase: 'apply',
    connector: 'mod',
    gameId: 7,
    requestId: 3,
    seconds: 5,
    mod: { effect: 'rain', values: { size: 2 }, players: [] },
    ...over,
  } as unknown as Record<string, unknown>,
});
const result = async (id = 'op1') => {
  await vi.waitFor(() => expect(data.has(`streamtool:game-ops:result:${id}`)).toBe(true));
  return JSON.parse(data.get(`streamtool:game-ops:result:${id}`) ?? '');
};

describe('game link', () => {
  it('hands an effect to the mod and brings its answer back', async () => {
    const got: unknown[] = [];
    const { welcome } = await open(hello, (m, ws) => {
      got.push(m);
      ws.send(JSON.stringify({ type: 'result', id: m.id, ok: true }));
    });
    await welcome;
    links.onCommand(command());
    expect(await result()).toEqual({ opId: 'op1', ok: true, touched: true });
    expect(got).toEqual([
      {
        type: 'start',
        id: 'op1',
        request: 3,
        effect: 'rain',
        values: { size: 2 },
        players: [],
        seconds: 5,
      },
    ]);
  });
  it('answers at once when nothing is connected, so the points go back', async () => {
    links.onCommand(command());
    expect(await result()).toMatchObject({ ok: false, touched: false });
  });
  it('calls an effect unsure when the connection breaks in the middle', async () => {
    const { welcome } = await open(hello, (_m, ws) => ws.terminate());
    await welcome;
    links.onCommand(command());
    expect(await result()).toMatchObject({ ok: false, touched: true });
  });
  it.each([
    ['no token', { type: 'hello', protocol: 1 }, 4001],
    ['another protocol', { ...hello, protocol: 9 }, 4003],
  ])('refuses %s', async (_name, message, code) => {
    const { closed } = await open(message, () => {});
    expect(await closed).toBe(code);
  });
  it('refuses a wrong token, and ignores operations of other connectors', async () => {
    found = [];
    const { closed } = await open({ ...hello, token: 'wrong' }, () => {});
    expect(await closed).toBe(4001);
    links.onCommand(command({ connector: 'minecraft' }));
    expect(data.size).toBe(0);
  });
  it('replaces an older connection of the same game', async () => {
    const first = await open(hello, () => {});
    await first.welcome;
    const second = await open(hello, () => {});
    await second.welcome;
    expect(await first.closed).toBe(4000);
    expect(data.has('streamtool:game-link:7')).toBe(true);
  });
});

describe('linkMessage', () => {
  it('sends keys to the helper, and a stop to both', () => {
    const base = { opId: 'o', connector: 'keys', gameId: 1, requestId: 2 } as const;
    expect(linkMessage({ ...base, phase: 'apply', keys: [{ key: 'c' }] })).toMatchObject({
      type: 'keys',
      keys: [{ key: 'c' }],
    });
    expect(linkMessage({ ...base, phase: 'undo' })).toMatchObject({ type: 'stop', request: 2 });
  });
});

describe('readModEffects', () => {
  it('keeps the good ones, without anything it does not know', () => {
    const list = readModEffects([
      { key: 'rain', name: ' Rain ', kind: 'bad', seconds: 5, enabled: true, pricePoints: -5 },
      { key: 'Bad Key' },
      { key: 'x', seconds: 99_999 },
      { key: 'y', params: [{ name: 'z', type: 'choice', options: ['a b'], default: 'a b' }] },
      null,
      { key: 'ok', params: [{ name: 'n', type: 'int', min: 1, max: 3, default: 1 }] },
    ]);
    expect(list.map((e) => e.key)).toEqual(['rain', 'ok']);
    expect(list[0]).toEqual({
      key: 'rain',
      name: 'Rain',
      description: '',
      kind: 'bad',
      durationSeconds: 5,
      definition: { mod: 'rain', params: [] },
    });
  });
  it('survives nonsense', () => expect(readModEffects('x')).toEqual([]));
});
