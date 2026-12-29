import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { WebSocketServer } from 'ws';
import type { IntegrationDeps, RunningIntegration } from '../types.js';
import { soundboardModule } from './soundboard.js';

let app: WebSocketServer;
let board: RunningIntegration;
let asked: Record<string, unknown>[];

/** Answers like the app does. */
beforeEach(async () => {
  asked = [];
  app = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await new Promise<void>((resolve) => app.once('listening', () => resolve()));
  app.on('connection', (socket, request) => {
    if (!request.url?.includes('token=right')) return;
    socket.send('{"event":{"source":"soundboard","type":"state"},"data":{}}');
    socket.on('message', (raw) => {
      const { id, ...body } = JSON.parse(String(raw));
      asked.push(body);
      if (body.sound === 'silent') return;
      const known = body.request !== 'Play' || body.sound === 'horn';
      socket.send(
        JSON.stringify(
          known ? { status: 'ok', id } : { status: 'error', error: 'no sound "x"', id },
        ),
      );
    });
  });
});
afterEach(async () => {
  await board.disable();
  for (const socket of app.clients) socket.terminate();
  app.close();
});
async function connect(token: string) {
  const { port } = app.address() as AddressInfo;
  const config = { address: `ws://127.0.0.1:${port}/?token=${token}` };
  board = soundboardModule.create({ config } as unknown as IntegrationDeps);
  await board.enable({});
}
const run = (type: string, payload = {}) => board.handleCommand?.(type, payload);

it('plays, stops and mutes, and passes on what the app answers', async () => {
  await connect('right');
  await vi.waitFor(() => expect(board.isConnected()).toBe(true));
  expect(await run('soundboard.play', { sound: 'horn' })).toEqual({ ok: true });
  expect(await run('soundboard.play', { sound: 'x' })).toEqual({
    ok: false,
    error: 'no sound "x"',
  });
  expect(await run('soundboard.stop')).toEqual({ ok: true });
  await run('soundboard.mute');
  await run('soundboard.mute', { muted: true });
  expect(asked).toEqual([
    { request: 'Play', sound: 'horn' },
    { request: 'Play', sound: 'x' },
    { request: 'StopAll' },
    { request: 'Mute' },
    { request: 'Mute', muted: true },
  ]);
  expect(await run('soundboard.play')).toEqual({ ok: false, error: 'no sound given' });
});

it('does not call itself connected with a wrong token', async () => {
  await connect('wrong');
  await vi.waitFor(() => expect(app.clients.size).toBe(1));
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(board.isConnected()).toBe(false);
});

it('ends what waits for an answer when the app goes away', async () => {
  await connect('right');
  await vi.waitFor(() => expect(board.isConnected()).toBe(true));
  const answer = run('soundboard.play', { sound: 'silent' });
  await vi.waitFor(() => expect(asked).toHaveLength(1));
  for (const socket of app.clients) socket.terminate();
  expect(await answer).toEqual({ ok: false, error: 'the soundboard went away' });
  expect(await run('soundboard.stop')).toEqual({
    ok: false,
    error: 'the soundboard is not connected',
  });
});

it('takes a new address when it is changed on the dashboard, with one connection', async () => {
  const { port } = app.address() as AddressInfo;
  // The registry changes this same object, then switches the integration off and on.
  const config = { address: `ws://127.0.0.1:${port}/?token=wrong` };
  board = soundboardModule.create({ config } as unknown as IntegrationDeps);
  await board.enable({});
  await vi.waitFor(() => expect(app.clients.size).toBe(1));
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  config.address = `ws://127.0.0.1:${port}/?token=right`;
  await board.disable();
  await board.enable({});
  for (let i = 0; i < 50 && !board.isConnected(); i++) await new Promise(setImmediate);
  await vi.advanceTimersByTimeAsync(6_000); // past the moment a lost connection is tried again
  vi.useRealTimers();
  await vi.waitFor(() => expect(board.isConnected()).toBe(true));
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(app.clients.size).toBe(1);
});
