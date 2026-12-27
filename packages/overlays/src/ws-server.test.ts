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

const { broadcastStreamEvent, createOverlayWsServer } = await import('./ws-server.js');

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
