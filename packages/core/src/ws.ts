/**
 * Streamer.bot v0.2 WebSocket server. This implements the general shape of
 * the SB v0.2 JSON protocol (subscribe by event source/type, broadcast
 * matching events, request/response action triggering, token auth) closely
 * enough for existing SB-targeting tools to be adaptable with minimal
 * changes. IMPORTANT CAVEAT: exact wire-format byte-for-byte parity with
 * real Streamer.bot v0.2 clients hasn't been verified against an actual SB
 * client library yet — if you're porting existing SB WebSocket code and it
 * doesn't connect cleanly, compare this against a captured session from a
 * real Streamer.bot instance and adjust the message shapes below; the
 * subscribe/broadcast/auth model is right, the exact field names may need
 * a pass.
 */
import { randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { StreamEvent } from '@streamtool/shared';
import { WebSocket, WebSocketServer } from 'ws';
import type { ExecutorDeps } from './executor.js';
import { runActionById } from './executor.js';

interface ClientState {
  authenticated: boolean;
  subscriptions: Set<string>; // "source.type", e.g. "twitch.follow", or "*" for everything
}

const clients = new Map<WebSocket, ClientState>();

function eventKey(event: StreamEvent): string {
  return `${event.platform}.${event.type}`;
}

export function createWsServer(
  server: import('node:http').Server,
  deps: ExecutorDeps,
  authToken?: string,
) {
  const wss = new WebSocketServer({ server, path: '/ws' });

  wss.on('connection', (socket: WebSocket, _req: IncomingMessage) => {
    const state: ClientState = { authenticated: !authToken, subscriptions: new Set() };
    clients.set(socket, state);

    socket.on('message', async (raw) => {
      let message: Record<string, unknown>;
      try {
        message = JSON.parse(raw.toString());
      } catch {
        socket.send(JSON.stringify({ status: 'error', error: 'invalid JSON' }));
        return;
      }

      const id = message.id as string | undefined;

      if (message.request === 'Auth') {
        state.authenticated = !authToken || message.token === authToken;
        socket.send(JSON.stringify({ status: state.authenticated ? 'ok' : 'error', id }));
        return;
      }

      if (!state.authenticated) {
        socket.send(JSON.stringify({ status: 'error', error: 'not authenticated', id }));
        return;
      }

      switch (message.request) {
        case 'Subscribe': {
          const events = (message.events as Record<string, string[]>) ?? {};
          for (const [source, types] of Object.entries(events)) {
            for (const type of types) {
              state.subscriptions.add(type === '*' ? `${source}.*` : `${source}.${type}`);
            }
          }
          socket.send(JSON.stringify({ status: 'ok', id }));
          break;
        }
        case 'Unsubscribe': {
          const events = (message.events as Record<string, string[]>) ?? {};
          for (const [source, types] of Object.entries(events)) {
            for (const type of types) state.subscriptions.delete(`${source}.${type}`);
          }
          socket.send(JSON.stringify({ status: 'ok', id }));
          break;
        }
        case 'DoAction': {
          const action = message.action as { id?: number } | undefined;
          if (!action?.id) {
            socket.send(JSON.stringify({ status: 'error', error: 'missing action.id', id }));
            break;
          }
          const syntheticEvent: StreamEvent = {
            id: randomUUID(),
            timestamp: new Date().toISOString(),
            platform: 'internal',
            type: 'chat.command',
            source: { userId: 'ws-client', username: 'ws-client', displayName: 'WebSocket Client' },
            data: (message.args as Record<string, unknown>) ?? {},
          };
          await runActionById(action.id, syntheticEvent, deps);
          socket.send(JSON.stringify({ status: 'ok', id }));
          break;
        }
        default:
          socket.send(
            JSON.stringify({ status: 'error', error: `unknown request "${message.request}"`, id }),
          );
      }
    });

    socket.on('close', () => clients.delete(socket));
  });

  return wss;
}

/** Broadcasts a StreamEvent to every subscribed, authenticated client — the "universal event firehose". */
export function broadcastEvent(event: StreamEvent): void {
  const key = eventKey(event);
  const wildcard = `${event.platform}.*`;
  const payload = JSON.stringify({
    event: { source: event.platform, type: event.type },
    data: event,
  });

  for (const [socket, state] of clients) {
    if (!state.authenticated || socket.readyState !== WebSocket.OPEN) continue;
    if (
      state.subscriptions.has(key) ||
      state.subscriptions.has(wildcard) ||
      state.subscriptions.has('*')
    ) {
      socket.send(payload);
    }
  }
}

/** Used by the websocket.broadcast action step — sends to every authenticated client regardless of subscription. */
export function broadcastRaw(message: unknown): void {
  const payload = JSON.stringify(message);
  for (const [socket, state] of clients) {
    if (state.authenticated && socket.readyState === WebSocket.OPEN) socket.send(payload);
  }
}
