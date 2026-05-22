import type { IncomingMessage, Server } from 'node:http';
import type { StreamEvent } from '@streamtool/shared';
import { WebSocket, WebSocketServer } from 'ws';
import { getUserOverlay } from './discovery.js';
import { BUILTIN_EVENT_TYPES } from './registry.js';

interface ClientState {
  overlay: string;
}

const clientsByOverlay = new Map<string, Set<WebSocket>>();
const stateBySocket = new Map<WebSocket, ClientState>();

function overlayEventTypes(overlay: string): string[] | '*' {
  if (overlay in BUILTIN_EVENT_TYPES) return BUILTIN_EVENT_TYPES[overlay];
  // user overlays get everything — they have no server-side registry entry to filter with
  return getUserOverlay(overlay) ? '*' : [];
}

function matches(overlay: string, type: string): boolean {
  const filter = overlayEventTypes(overlay);
  return filter === '*' || filter.includes(type as never);
}

export function createOverlayWsServer(server: Server) {
  const wss = new WebSocketServer({ noServer: true });

  server.on('upgrade', (req: IncomingMessage, socket, head) => {
    const url = new URL(req.url ?? '', 'http://internal');
    const match = url.pathname.match(/^\/overlays\/(?:user\/)?([^/]+)\/ws$/);
    if (!match) return; // not an overlay WS path — let other upgrade handlers (if any) take it

    wss.handleUpgrade(req, socket, head, (ws) => {
      const overlay = match[1];
      stateBySocket.set(ws, { overlay });
      if (!clientsByOverlay.has(overlay)) clientsByOverlay.set(overlay, new Set());
      clientsByOverlay.get(overlay)?.add(ws);

      ws.send(JSON.stringify({ kind: 'config', config: { overlay } }));

      ws.on('close', () => {
        stateBySocket.delete(ws);
        clientsByOverlay.get(overlay)?.delete(ws);
      });
    });
  });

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

/** Forwards a StreamEvent to every overlay whose registered event-type filter matches it. */
export function broadcastStreamEvent(event: StreamEvent): void {
  for (const overlay of clientsByOverlay.keys()) {
    if (matches(overlay, event.type)) {
      sendToOverlay(overlay, { kind: 'event', event });
    }
  }
}

/** Used for overlay.trigger commands, tip-cup total pushes, and the dashboard's test-fire button. */
export function pushToOverlay(
  overlay: string,
  type: string,
  data: Record<string, unknown>,
): number {
  return sendToOverlay(overlay, {
    kind: 'event',
    event: {
      type,
      data,
      platform: 'internal',
      source: { userId: '', username: '', displayName: '' },
    },
  });
}

export function connectedOverlayNames(): string[] {
  return [...clientsByOverlay.keys()].filter((name) => (clientsByOverlay.get(name)?.size ?? 0) > 0);
}
