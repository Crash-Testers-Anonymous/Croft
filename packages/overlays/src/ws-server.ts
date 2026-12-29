import { randomUUID } from 'node:crypto';
import type { IncomingMessage, Server } from 'node:http';
import { createLogger, type StreamEvent } from '@streamtool/shared';
import { WebSocket, WebSocketServer } from 'ws';
import { isAlertsEnabled } from './alerts-gate.js';
import { OVERLAYS_TOKEN } from './config.js';
import { getUserOverlay } from './discovery.js';
import { GAME_LINK_PATH } from './game-link.js';
import { toOverlayJson } from './public-ids.js';
import { BUILTIN_EVENT_TYPES, isBuiltinOverlayName, isSafeOverlayName } from './registry.js';
import { toScreenEvent } from './screen-filter.js';
import type { LiveSettings } from './settings.js';
import { alertTextFiltered, FILTERED_OVERLAYS, filterEvent, isBlocked } from './viewer-filter.js';

const HEARTBEAT_INTERVAL_MS = 30_000;
const log = createLogger('overlays');

interface ClientState {
  overlay: string;
  /** A streamer's own overlay (/overlays/user/<name>), which may share a built-in's name. */
  user: boolean;
  isAlive: boolean;
}

const clientsByOverlay = new Map<string, Set<WebSocket>>();
const stateBySocket = new Map<WebSocket, ClientState>();
function eventTypesFor(overlay: string, user: boolean): string[] | '*' | null {
  if (!user && isBuiltinOverlayName(overlay)) return BUILTIN_EVENT_TYPES[overlay];
  // not a known overlay at all (including a user overlay removed since connect)
  return getUserOverlay(overlay) ? '*' : null;
}

function addClient(overlay: string, user: boolean, ws: WebSocket): void {
  stateBySocket.set(ws, { overlay, user, isAlive: true });
  if (!clientsByOverlay.has(overlay)) clientsByOverlay.set(overlay, new Set());
  clientsByOverlay.get(overlay)?.add(ws);
}

function removeClient(ws: WebSocket): void {
  const state = stateBySocket.get(ws);
  stateBySocket.delete(ws);
  if (!state) return;
  const set = clientsByOverlay.get(state.overlay);
  set?.delete(ws);
  if (set && set.size === 0) clientsByOverlay.delete(state.overlay); // don't leak empty Sets forever
}

/** Same-origin check: a WS connection carrying a foreign Origin means some other website's JS
 * opened it directly (WebSocket is exempt from CORS), not our own overlay page. Requests with
 * no Origin header (OBS's embedded browser sources, curl, non-browser clients) are allowed
 * through since there's nothing to compare against. */
function isAllowedOrigin(req: IncomingMessage): boolean {
  const origin = req.headers.origin;
  if (!origin) return true;
  // Behind the dashboard or another proxy the page's host is the forwarded one. No website can make
  // a browser send that header.
  const hosts = [req.headers.host, req.headers['x-forwarded-host']];
  try {
    return hosts.includes(new URL(origin).host);
  } catch {
    return false;
  }
}

export function createOverlayWsServer(
  server: Server,
  loadSettings?: (overlay: string) => Promise<LiveSettings | null>,
) {
  const wss = new WebSocketServer({ noServer: true });

  server.on('upgrade', (req: IncomingMessage, socket, head) => {
    const url = new URL(req.url ?? '', 'http://internal');
    if (url.pathname === GAME_LINK_PATH) return; // handled by game-link.ts
    const match = url.pathname.match(/^\/overlays\/(user\/)?([^/]+)\/ws$/);
    if (!match) {
      socket.destroy(); // not an overlay WS path — reject explicitly, don't leak the connection
      return;
    }

    const overlay = match[2];
    // a bare /overlays/<name>/ws is the built-in of that name, else the user overlay
    const user = Boolean(match[1]) || !isBuiltinOverlayName(overlay);
    if (!isSafeOverlayName(overlay)) {
      socket.destroy();
      return;
    }
    const eventTypes = eventTypesFor(overlay, user);
    if (eventTypes === null) {
      socket.destroy(); // unknown overlay name — refuse rather than silently accumulating state for it
      return;
    }
    if (!isAllowedOrigin(req)) {
      socket.destroy();
      return;
    }
    if (OVERLAYS_TOKEN && url.searchParams.get('token') !== OVERLAYS_TOKEN) {
      socket.destroy();
      return;
    }

    wss.handleUpgrade(req, socket, head, (ws) => {
      addClient(overlay, user, ws);
      ws.send(JSON.stringify({ kind: 'config', config: { overlay } }));
      ws.on('pong', () => {
        const state = stateBySocket.get(ws);
        if (state) state.isAlive = true;
      });
      ws.on('close', () => removeClient(ws));
      // Sent on every (re)connect, so an overlay that missed a change catches up.
      // a user overlay has no built-in settings, whatever its name
      (user && isBuiltinOverlayName(overlay) ? undefined : loadSettings?.(overlay))
        ?.then((live) => {
          if (live && ws.readyState === WebSocket.OPEN) {
            ws.send(toOverlayJson({ kind: 'settings', ...live }));
          }
        })
        .catch((err) => log.error('failed to load overlay settings', { overlay, error: err }));
    });
  });

  const heartbeat = setInterval(() => {
    for (const [ws, state] of stateBySocket) {
      if (!state.isAlive) {
        ws.terminate(); // no pong since the last tick — dead connection (e.g. OBS half-closed the source)
        continue;
      }
      state.isAlive = false;
      ws.ping();
    }
  }, HEARTBEAT_INTERVAL_MS);
  wss.on('close', () => clearInterval(heartbeat));

  return wss;
}

function sendToOverlay(overlay: string, payload: unknown): number {
  const sockets = clientsByOverlay.get(overlay);
  if (!sockets) return 0;
  const message = toOverlayJson(payload);
  let sent = 0;
  for (const socket of sockets) {
    if (socket.readyState === WebSocket.OPEN) {
      socket.send(message);
      sent++;
    }
  }
  return sent;
}

/** Never forward `raw` to a browser source — it's the untouched upstream payload (e.g. a Ko-fi
 * webhook body carries the donor's email) and is documented in @streamtool/shared as
 * debugging-only, not something that should ever leave the backend. */
function stripRaw(event: StreamEvent): Omit<StreamEvent, 'raw'> {
  const { raw: _raw, ...rest } = event;
  return rest;
}

export function pushSettings(overlay: string, live: LiveSettings): number {
  return sendToOverlay(overlay, { kind: 'settings', ...live });
}

/** Every open overlay page loads again, to start with the new look. */
export function reloadOverlays(): void {
  for (const socket of stateBySocket.keys()) {
    if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ kind: 'reload' }));
  }
}

/** Forwards a StreamEvent to every overlay whose registered event-type filter matches it. The
 * filtering is for the built-in overlays only; a streamer's own gets everything. */
export function broadcastStreamEvent(event: StreamEvent): void {
  const safeEvent = stripRaw(event);
  // Chat of a viewer who was removed; what moderates them must still arrive.
  const { userId, username } = event.source;
  const mutedChat =
    (event.type === 'chat.message' || event.type === 'chat.command') &&
    isBlocked(userId || username);
  for (const [socket, { overlay, user }] of stateBySocket) {
    const filter = eventTypesFor(overlay, user);
    if (filter !== '*' && !filter?.includes(event.type as never)) continue;
    let out: Omit<StreamEvent, 'raw'> | null = safeEvent;
    if (!user) {
      if (mutedChat) continue;
      // !alerts mod command (alerts-gate.ts) — mutes only the alert-box overlay's popups/FX,
      // every other overlay (chat-box, sub-train, home feed, etc.) keeps receiving events.
      if (overlay === 'alert-box' && !isAlertsEnabled()) continue;
      // the stream screens show no chat that automod would act on (screen-filter.ts)
      if (overlay === 'screens') out = toScreenEvent(safeEvent);
      else if (FILTERED_OVERLAYS.has(overlay)) {
        out = filterEvent(safeEvent, overlay !== 'alert-box' || alertTextFiltered(event.type));
      }
    }
    if (out && socket.readyState === WebSocket.OPEN) {
      socket.send(toOverlayJson({ kind: 'event', event: out }));
    }
  }
}

/** Used for overlay.trigger commands, tip-cup total pushes, and the dashboard's test-fire button.
 * Synthesizes a complete StreamEvent shape (not a partial) so overlay handlers written against
 * `on('*', ...)` don't need special-casing for trigger-originated events. */
export function pushToOverlay(
  overlay: string,
  type: string,
  data: Record<string, unknown>,
): number {
  const event: StreamEvent = {
    id: randomUUID(),
    timestamp: new Date().toISOString(),
    platform: 'internal',
    type: type as StreamEvent['type'],
    source: { userId: 'system', username: 'system', displayName: 'System' },
    data,
  };
  return sendToOverlay(overlay, { kind: 'event', event });
}

export function connectedOverlayNames(): string[] {
  return [...clientsByOverlay.keys()].filter((name) => (clientsByOverlay.get(name)?.size ?? 0) > 0);
}
