/**
 * Bridges core's existing Streamer.bot-v0.2 WebSocket (packages/core/src/ws.ts) into a
 * same-process event emitter every dashboard Server-Sent-Events client (see
 * app/api/home-feed/stream/route.ts) subscribes to — replacing the Overview page's old 5s
 * polling loop with a live push, per the review's "replace the 5s home-feed poll with the
 * existing WebSocket" recommendation, while reusing core's WS server rather than standing up a
 * second one.
 *
 * Architecture note on why this is SSE-to-the-browser + one server-side WS connection to core,
 * not the browser connecting to core's WS directly: core's `/ws` is authenticated with
 * CORE_WS_TOKEN, a shared secret every plugin/tool speaking the Streamer.bot protocol presents —
 * shipping that token to the browser (so it could authenticate directly) would mean every
 * dashboard visitor's browser holds a credential that lets ANY client subscribe to/trigger
 * actions on core, independent of the dashboard's own session auth. Bridging server-side keeps
 * CORE_WS_TOKEN exactly where every other server-only secret in this codebase lives (env vars
 * read only by Node server code, never sent to a browser), and the browser's own trust boundary
 * stays exactly what it already is: an authenticated dashboard session, enforced by proxy.ts.
 *
 * Also why one shared upstream connection (not one per browser tab): core's own CORE_WS_MAX_CLIENTS
 * caps total WS connections it will accept (default 200) — a dashboard with many open tabs each
 * opening its own upstream connection would compete with every other legitimate WS client
 * (overlays' own consumers, third-party Streamer.bot-protocol tools) for that same budget. One
 * shared connection, fanned out in-process via EventEmitter, uses exactly one of core's WS slots
 * regardless of how many browser tabs are open.
 */
import { EventEmitter } from 'node:events';
import { createLogger } from '@streamtool/shared';
import WebSocket from 'ws';

const log = createLogger('dashboard');

const CORE_WS_URL = `${(process.env.CORE_URL ?? 'http://core:4000').replace(/^http/, 'ws')}/ws`;
const CORE_WS_TOKEN = process.env.CORE_WS_TOKEN;

/** Backoff schedule for reconnecting to core after a dropped connection — capped, not unbounded,
 * so a prolonged core outage settles into a steady 30s retry cadence rather than hammering it (or
 * growing the delay forever and taking arbitrarily long to notice core came back). */
const RECONNECT_DELAYS_MS = [1000, 2000, 5000, 10_000, 30_000];

/** Emits a 'event' for every StreamEvent core broadcasts, and a 'status' event
 * ('connected' | 'disconnected') whenever the upstream connection state changes — the latter is
 * what the SSE route surfaces as HomeFeed's existing "Live — updates automatically" /
 * "Reconnecting…" indicator, same UI signal the old polling implementation already had. */
const bus = new EventEmitter();
// Many browser tabs' SSE handlers all add a listener to the same bus — default 10 would log an
// EventEmitter memory-leak warning well within normal usage (a handful of open dashboard tabs).
bus.setMaxListeners(0);

let authenticated = false;
let reconnectAttempt = 0;
let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
let started = false;

function scheduleReconnect(): void {
  if (reconnectTimer) return; // a reconnect is already scheduled
  const delay = RECONNECT_DELAYS_MS[Math.min(reconnectAttempt, RECONNECT_DELAYS_MS.length - 1)];
  reconnectAttempt++;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = undefined;
    connect();
  }, delay);
  // Doesn't keep the dashboard process alive on its own — same convention as every other
  // background interval/timeout in this codebase (see e.g. redis-bus.ts's poller.unref() calls).
  reconnectTimer.unref();
}

function connect(): void {
  if (!CORE_WS_TOKEN) {
    // No CORE_WS_TOKEN configured — core's own ws.ts already logs loudly and (in production)
    // refuses to start unauthenticated, so this isn't a NEW failure mode to warn about loudly
    // again here; it just means this bridge has nothing to connect to. Falling back to "not
    // live" (HomeFeed shows "Reconnecting…" forever) is honest, not silent — a streamer who
    // hasn't set CORE_WS_TOKEN yet still sees the Overview page's data via each SSE connection's
    // own initial snapshot (see the route handler), just without live push.
    return;
  }

  const ws = new WebSocket(CORE_WS_URL);

  ws.on('open', () => {
    ws.send(JSON.stringify({ request: 'Auth', token: CORE_WS_TOKEN, id: 'auth' }));
  });

  ws.on('message', (raw) => {
    let message: Record<string, unknown>;
    try {
      message = JSON.parse(raw.toString());
    } catch (err) {
      log.error('core WS bridge: failed to parse message', { error: err });
      return;
    }
    // The Auth response ({status, id: 'auth'}) — on success, subscribe to every event. Anything
    // else with a `data` field is an event broadcast (see core's ws.ts broadcastEvent shape).
    if (message.id === 'auth') {
      if (message.status === 'ok') {
        ws.send(JSON.stringify({ request: 'Subscribe', events: { '*': ['*'] }, id: 'sub' }));
        authenticated = true;
        reconnectAttempt = 0; // reset backoff on a fully successful (auth+subscribe) connection
        bus.emit('status', 'connected');
      } else {
        log.error("core WS bridge: authentication rejected — check CORE_WS_TOKEN matches core's");
        ws.close();
      }
      return;
    }
    if (message.data) {
      bus.emit('event', message.data);
    }
  });

  ws.on('close', () => {
    authenticated = false;
    bus.emit('status', 'disconnected');
    scheduleReconnect();
  });

  // 'error' always fires alongside 'close' for a ws client (per the ws package's own docs) — no
  // separate handling needed here beyond preventing an unhandled 'error' event from crashing the
  // process, same reasoning as core's own ws.ts's per-socket error listener.
  ws.on('error', (err) => {
    log.error('core WS bridge connection error', { error: err });
  });
}

/** Starts the bridge's single upstream connection. Idempotent — safe to call from every SSE
 * route handler invocation; only the first call actually opens a connection. Next.js may run
 * multiple worker processes/instances in some deployment modes, in which case each process gets
 * its own bridge connection (each still counts as exactly one core WS slot, consistent with the
 * per-process module-singleton pattern already used elsewhere in this codebase, e.g.
 * packages/db/src/client.ts's pool). */
export function ensureCoreWsBridgeStarted(): void {
  if (started) return;
  started = true;
  connect();
}

export function onCoreEvent(listener: (event: unknown) => void): () => void {
  bus.on('event', listener);
  return () => bus.off('event', listener);
}

export function onCoreWsStatus(
  listener: (status: 'connected' | 'disconnected') => void,
): () => void {
  bus.on('status', listener);
  return () => bus.off('status', listener);
}

/** Point-in-time status, for the SSE route's very first message (a fresh subscriber shouldn't
 * have to wait for the NEXT status change to learn whether the bridge is currently connected). */
export function currentCoreWsStatus(): 'connected' | 'disconnected' {
  return authenticated ? 'connected' : 'disconnected';
}
