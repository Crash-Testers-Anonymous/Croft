import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { StreamEvent } from '@streamtool/shared';
import { expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';

vi.mock('./config.js', () => ({ OVERLAYS_TOKEN: '' }));
vi.mock('./alerts-gate.js', () => ({ isAlertsEnabled: () => true }));
// a streamer's own overlay that has the name of a new built-in one
vi.mock('./discovery.js', () => ({
  getUserOverlay: (name: string) => (name === 'goals' ? { name } : undefined),
}));

const { broadcastStreamEvent, createOverlayWsServer, pushToOverlay } = await import(
  './ws-server.js'
);
const { setFilterState } = await import('./viewer-filter.js');

it("keeps a user overlay's events when a built-in overlay has the same name", async () => {
  const server = createServer();
  const wss = createOverlayWsServer(server);
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const { port } = server.address() as AddressInfo;
  const seen: Record<string, string[]> = { user: [], builtin: [] };
  const open = (path: string, into: string) =>
    new Promise<WebSocket>((done) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}${path}`);
      ws.on('message', (raw) => {
        const msg = JSON.parse(String(raw));
        if (msg.kind === 'event') seen[into].push(msg.event.type);
      });
      ws.on('open', () => done(ws));
    });
  const sockets = [
    await open('/overlays/user/goals/ws', 'user'),
    await open('/overlays/goals/ws', 'builtin'),
  ];
  broadcastStreamEvent({
    id: '1',
    timestamp: new Date().toISOString(),
    platform: 'twitch',
    type: 'follow',
    source: { userId: '1', username: 'a', displayName: 'A' },
    data: {},
  } as StreamEvent);
  await vi.waitFor(() => expect(seen.user).toEqual(['follow']));
  expect(seen.builtin).toEqual([]);
  for (const ws of sockets) ws.terminate();
  wss.close();
  server.close();
});

it("never sends a donor's e-mail, and a block still names the same donor", async () => {
  const server = createServer();
  const wss = createOverlayWsServer(server);
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const { port } = server.address() as AddressInfo;
  const lines: string[] = [];
  const ws = new WebSocket(`ws://127.0.0.1:${port}/overlays/alert-box/ws`);
  ws.on('message', (raw) => lines.push(String(raw)));
  await new Promise((done) => ws.on('open', done));
  const id = 'paypal:donor@example.com';
  const donation = {
    id: '1',
    timestamp: new Date().toISOString(),
    platform: 'paypal',
    type: 'donation',
    source: { userId: id, username: 'Sam', displayName: 'Sam' },
    data: { amount: 5 },
  } as StreamEvent;
  broadcastStreamEvent(donation);
  pushToOverlay('alert-box', 'alert.block_user', { userId: id });
  pushToOverlay('alert-box', 'alert.unblock_user', { userId: id });
  const events = () => lines.map((l) => JSON.parse(l)).filter((m) => m.kind === 'event');
  await vi.waitFor(() => expect(events()).toHaveLength(3));
  expect(lines.join()).not.toContain('example.com');
  const [sent, block, unblock] = events().map((m) => m.event);
  expect(sent.source.userId).toMatch(/^paypal:[0-9a-f]{16}$/);
  expect(block.data.userId).toBe(sent.source.userId);
  expect(unblock.data.userId).toBe(sent.source.userId);
  expect(donation.source.userId).toBe(id); // only what is sent changes

  // The server's own filter knows the donor by the stored id and by the one overlays see.
  for (const blocked of [id, sent.source.userId]) {
    setFilterState({ blocked: [blocked] });
    broadcastStreamEvent(donation);
  }
  setFilterState({ blocked: [] });
  broadcastStreamEvent(donation);
  await vi.waitFor(() => expect(events()).toHaveLength(4));
  ws.terminate();
  wss.close();
  server.close();
});

it('takes a page from its own address, also behind a proxy, and from no other site', async () => {
  const server = createServer();
  const wss = createOverlayWsServer(server);
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const { port } = server.address() as AddressInfo;
  const opens = (headers: Record<string, string>) =>
    new Promise<boolean>((done) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/overlays/boss/ws`, { headers });
      ws.on('open', () => {
        ws.terminate();
        done(true);
      });
      ws.on('error', () => done(false));
    });
  const origin = 'https://croft.example.com';
  expect(await opens({ origin: `http://127.0.0.1:${port}` })).toBe(true);
  expect(await opens({ origin, 'x-forwarded-host': 'croft.example.com' })).toBe(true);
  expect(await opens({ origin })).toBe(false);
  expect(
    await opens({ origin: 'https://evil.example', 'x-forwarded-host': 'croft.example.com' }),
  ).toBe(false);
  wss.close();
  server.close();
});
