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
import { constantTimeEqual, createLogger, type StreamEvent } from '@streamtool/shared';
import { WebSocket, WebSocketServer } from 'ws';
import type { ExecutorDeps } from './executor.js';
import { runActionById } from './executor.js';

const log = createLogger('core');

interface ClientState {
  authenticated: boolean;
  subscriptions: Set<string>; // "source.type", e.g. "twitch.follow", or "*" for everything
  isAlive: boolean;
}

const clients = new Map<WebSocket, ClientState>();

const HEARTBEAT_INTERVAL_MS = 30_000;
const MAX_CLIENTS = Number(process.env.CORE_WS_MAX_CLIENTS ?? 200);

function eventKey(event: StreamEvent): string {
  return `${event.platform}.${event.type}`;
}

export function createWsServer(
  server: import('node:http').Server,
  deps: ExecutorDeps,
  authToken?: string,
) {
  if (!authToken) {
    if (process.env.NODE_ENV === 'production') {
      throw new Error(
        '[core] CORE_WS_TOKEN is not set. Refusing to start an open WS server in production — ' +
          'generate one with `openssl rand -base64 32` and set CORE_WS_TOKEN in .env.',
      );
    }
    log.warn(
      'CORE_WS_TOKEN is not set — WS server is UNAUTHENTICATED. Only acceptable for local development.',
    );
  }

  const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 1024 * 1024 });

  wss.on('connection', (socket: WebSocket, _req: IncomingMessage) => {
    if (clients.size >= MAX_CLIENTS) {
      socket.close(1013, 'too many connections');
      return;
    }

    const state: ClientState = {
      authenticated: !authToken,
      subscriptions: new Set(),
      isAlive: true,
    };
    clients.set(socket, state);

    socket.on('pong', () => {
      state.isAlive = true;
    });

    // An unhandled 'error' event on a ws socket is not caught anywhere else and would otherwise
    // crash the process — every socket needs its own listener even if all it does is log.
    socket.on('error', (err) => {
      log.error('ws client error', { error: err });
    });

    socket.on('message', (raw) => {
      void handleMessage(socket, state, raw, deps, authToken).catch((err) => {
        log.error('ws message handling failed', { error: err });
      });
    });

    socket.on('close', () => clients.delete(socket));
  });

  wss.on('error', (err) => {
    log.error('ws server error', { error: err });
  });

  // Dead-connection detection — a half-open TCP connection (client's machine slept, network
  // dropped mid-session) never fires 'close' on its own. Ping every 30s; a client that didn't
  // pong since the last ping gets terminated so it stops occupying a slot forever.
  const heartbeat = setInterval(() => {
    for (const [socket, state] of clients) {
      if (!state.isAlive) {
        socket.terminate();
        clients.delete(socket);
        continue;
      }
      state.isAlive = false;
      socket.ping();
    }
  }, HEARTBEAT_INTERVAL_MS);
  wss.on('close', () => clearInterval(heartbeat));

  return wss;
}

async function handleMessage(
  socket: WebSocket,
  state: ClientState,
  raw: import('ws').RawData,
  deps: ExecutorDeps,
  authToken: string | undefined,
): Promise<void> {
  let message: Record<string, unknown>;
  try {
    message = JSON.parse(raw.toString());
  } catch {
    socket.send(JSON.stringify({ status: 'error', error: 'invalid JSON' }));
    return;
  }

  const id = message.id as string | undefined;

  if (message.request === 'Auth') {
    const presented = typeof message.token === 'string' ? message.token : '';
    state.authenticated =
      !authToken || (presented.length > 0 && constantTimeEqual(presented, authToken));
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
          // '*' source + '*' type together means "every event, any platform" — the global
          // wildcard broadcastEvent's own subscriptions.has('*') check below already looks for,
          // but which nothing in this handler could previously ever produce: every other branch
          // always prefixes with the literal source string (even '*' itself, producing an inert
          // "*.*" that matches no real event's `${platform}.${type}` or `${platform}.*` key).
          // Subscribing per-platform with type '*' (e.g. {twitch: ['*']}) is unaffected — that
          // path still produces `${source}.*` exactly as before.
          if (source === '*' && type === '*') {
            state.subscriptions.add('*');
          } else {
            state.subscriptions.add(type === '*' ? `${source}.*` : `${source}.${type}`);
          }
        }
      }
      socket.send(JSON.stringify({ status: 'ok', id }));
      break;
    }
    case 'Unsubscribe': {
      const events = (message.events as Record<string, string[]>) ?? {};
      for (const [source, types] of Object.entries(events)) {
        for (const type of types) {
          if (source === '*' && type === '*') {
            state.subscriptions.delete('*');
          } else {
            state.subscriptions.delete(`${source}.${type}`);
          }
        }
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
      await runActionById(action.id, syntheticEvent, deps, 0, { origin: 'websocket' });
      socket.send(JSON.stringify({ status: 'ok', id }));
      break;
    }
    default:
      socket.send(
        JSON.stringify({ status: 'error', error: `unknown request "${message.request}"`, id }),
      );
  }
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
