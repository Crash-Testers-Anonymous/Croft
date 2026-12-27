import { randomUUID } from 'node:crypto';
import type { IncomingMessage, Server } from 'node:http';
import { createLogger, type StreamEvent } from '@streamtool/shared';
import { WebSocket, WebSocketServer } from 'ws';
import { isAlertsEnabled } from './alerts-gate.js';
import { OVERLAYS_TOKEN } from './config.js';
import { getUserOverlay } from './discovery.js';
import { BUILTIN_EVENT_TYPES, isBuiltinOverlayName, isSafeOverlayName } from './registry.js';
import type { LiveSettings } from './settings.js';
import { alertTextFiltered, FILTERED_OVERLAYS, filterEvent } from './viewer-filter.js';

const HEARTBEAT_INTERVAL_MS = 30_000;
const log = createLogger('overlays');

interface ClientState {
  overlay: string;
  isAlive: boolean;
}

const clientsByOverlay = new Map<string, Set<WebSocket>>();
const stateBySocket = new Map<WebSocket, ClientState>();
// Filters are per-overlay, not per-connection — cached here and only recomputed for user
// overlays (whose set can change at runtime via discovery); builtin filters are static.
const filterCache = new Map<string, string[] | '*'>();

function eventTypesFor(overlay: string): string[] | '*' | null {
  if (isBuiltinOverlayName(overlay)) return BUILTIN_EVENT_TYPES[overlay];
  if (!getUserOverlay(overlay)) {
    filterCache.delete(overlay);
    return null; // not a known overlay at all (including a user overlay removed since connect)
  }
  filterCache.set(overlay, '*');
  return '*';
}

function addClient(overlay: string, ws: WebSocket): void {
  stateBySocket.set(ws, { overlay, isAlive: true });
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
  const host = req.headers.host;
  try {
    return new URL(origin).host === host;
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
    const match = url.pathname.match(/^\/overlays\/(?:user\/)?([^/]+)\/ws$/);
    if (!match) {
      socket.destroy(); // not an overlay WS path — reject explicitly, don't leak the connection
      return;
    }

    const overlay = match[1];
    if (!isSafeOverlayName(overlay)) {
      socket.destroy();
      return;
    }
    const eventTypes = eventTypesFor(overlay);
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
      addClient(overlay, ws);
      ws.send(JSON.stringify({ kind: 'config', config: { overlay } }));
      ws.on('pong', () => {
        const state = stateBySocket.get(ws);
        if (state) state.isAlive = true;
      });
      ws.on('close', () => removeClient(ws));
      // Sent on every (re)connect, so an overlay that missed a change catches up.
      loadSettings?.(overlay)
        .then((live) => {
          if (live && ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ kind: 'settings', ...live }));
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
  const message = JSON.stringify(payload);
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

/** Forwards a StreamEvent to every overlay whose registered event-type filter matches it. */
export function broadcastStreamEvent(event: StreamEvent): void {
  const safeEvent = stripRaw(event);
  for (const overlay of clientsByOverlay.keys()) {
    // !alerts mod command (alerts-gate.ts) — mutes only the alert-box overlay's popups/FX,
    // every other overlay (chat-box, sub-train, home feed, etc.) keeps receiving events normally.
    if (overlay === 'alert-box' && !isAlertsEnabled()) continue;
    const filter = filterCache.get(overlay) ?? eventTypesFor(overlay);
    if (filter === '*' || filter?.includes(event.type as never)) {
      const shown = FILTERED_OVERLAYS.has(overlay)
        ? filterEvent(safeEvent, overlay !== 'alert-box' || alertTextFiltered(event.type))
        : safeEvent;
      if (shown) sendToOverlay(overlay, { kind: 'event', event: shown });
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
