import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { WebSocketServer } from 'ws';
import type { RunningIntegration } from '../types.js';
import { vtubeStudioModule } from './vtubestudio.js';

/** A VTube Studio that knows one expression. */
let server: WebSocketServer;
let asked: { messageType: string; data: Record<string, unknown> }[];
let vts: RunningIntegration;

beforeEach(async () => {
  asked = [];
  server = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await new Promise((resolve) => server.once('listening', resolve));
  server.on('connection', (socket) =>
    socket.on('message', (raw) => {
      const { requestID, messageType, data } = JSON.parse(String(raw));
      asked.push({ messageType, data });
      const unknown = data?.expressionFile && data.expressionFile !== 'happy.exp3.json';
      socket.send(
        JSON.stringify({
          requestID,
          messageType: unknown ? 'APIError' : messageType.replace('Request', 'Response'),
          data: unknown ? { errorID: 550, message: 'not found' } : { authenticated: true },
        }),
      );
    }),
  );
  vts = vtubeStudioModule.create({
    config: { url: `ws://127.0.0.1:${(server.address() as AddressInfo).port}`, authToken: 'x' },
    publish: vi.fn(),
  } as never);
  await vts.enable({} as never);
  await vi.waitFor(() => expect(vts.isConnected()).toBe(true));
});
afterEach(async () => {
  await vts.disable();
  server.close();
});

it('sets an expression on or off', async () => {
  const command = { command: 'SetExpression', expressionFile: 'happy.exp3.json', active: true };
  expect(await vts.handleCommand?.('vtubestudio.command', command)).toMatchObject({ ok: true });
  expect(asked.at(-1)).toEqual({
    messageType: 'ExpressionActivationRequest',
    data: { expressionFile: 'happy.exp3.json', active: true },
  });
});

it('says so when VTube Studio refuses', async () => {
  const command = { command: 'SetExpression', expressionFile: 'gone.exp3.json', active: true };
  expect(await vts.handleCommand?.('vtubestudio.command', command)).toEqual({
    ok: false,
    error: 'VTube Studio: not found',
  });
});
