/**
 * T.I.T.S. (Tipping Interactive Text-to-Speech) integration. T.I.T.S. is a
 * local Windows desktop app that listens to various tip/donation platforms
 * and plays alerts/TTS locally; it exposes a local WebSocket server other
 * local apps can connect to, in the same spirit as OBS's obs-websocket or
 * VTube Studio's local API (see obs.ts / vtubestudio.ts) — this is NOT a
 * cloud webhook, it's a connection to a websocket server running on the
 * streamer's own PC.
 *
 * BEST-EFFORT IMPLEMENTATION — UNVERIFIED AGAINST A REAL T.I.T.S. INSTANCE:
 * T.I.T.S.'s websocket API is community-documented, not officially
 * published, and we don't have access to a running instance to confirm the
 * exact wire protocol. Everything below is a reasonable guess modeled on
 * the shape of similar local-app APIs (OBS/VTS) and should be treated as a
 * starting point, not a spec:
 *   - Default port 24051 is a best-effort guess based on community
 *     references, not an official spec — hence configurable via `url`.
 *   - We don't know whether T.I.T.S. requires an auth handshake before
 *     sending/receiving events (VTS does, OBS optionally does) — this
 *     implementation assumes no handshake is required and starts
 *     listening immediately on connect. If a real instance requires one,
 *     this needs a request/response exchange added, following
 *     vtubestudio.ts's `authenticate()` as a template.
 *   - We don't know the exact JSON shape T.I.T.S. sends for "a tip came
 *     in" — parsing below is deliberately defensive/tolerant, checking a
 *     handful of plausible field name variants (amount/name/message) with
 *     fallbacks, rather than assuming one exact schema.
 * All of the above needs verification against a real, running T.I.T.S.
 * instance before this should be considered production-solid.
 */

import type { Platform } from '@streamtool/shared';
import { createLogger } from '@streamtool/shared';
import { WebSocket } from 'ws';
import type { IntegrationDeps, IntegrationModule, RunningIntegration } from '../types.js';

// 'tits' isn't in @streamtool/shared's Platform union yet — this integration
// can't add it (types.ts is out of scope for this change), so it's cast
// here. Add `| 'tits'` to Platform in packages/shared/src/types.ts to drop
// this cast — see the accompanying report for the exact snippet.
const TITS_PLATFORM = 'tits' as Platform;

const log = createLogger('integrations');

interface TitsConfig {
  url?: string;
}

// Best-effort guess at T.I.T.S.'s default local websocket port, based on
// community documentation — not an official spec. Verify against a real
// instance and adjust `url` in config if it differs.
const DEFAULT_URL = 'ws://localhost:24051';
const RECONNECT_DELAY_MS = 5000;
const MAX_PAYLOAD_BYTES = 5_000_000;

/**
 * A tip/donation event, in whatever shape T.I.T.S. actually sends it. We
 * don't know the real field names for certain, so this accepts several
 * plausible variants defensively rather than assuming one exact schema —
 * verify against a real instance and tighten this once confirmed.
 */
interface TitsRawMessage {
  type?: string;
  event?: string;
  data?: Record<string, unknown>;
  amount?: unknown;
  name?: unknown;
  username?: unknown;
  message?: unknown;
  [key: string]: unknown;
}

/** Loosely matches whatever T.I.T.S. calls its "a tip came in" event. */
function looksLikeDonationEvent(msg: TitsRawMessage): boolean {
  const kind = String(msg.type ?? msg.event ?? '').toLowerCase();
  return kind.includes('tip') || kind.includes('donation') || kind.includes('alert');
}

function pickString(...candidates: unknown[]): string | undefined {
  for (const c of candidates) {
    if (typeof c === 'string' && c.length > 0) return c;
  }
  return undefined;
}

function pickNumber(...candidates: unknown[]): number | undefined {
  for (const c of candidates) {
    if (typeof c === 'number' && Number.isFinite(c)) return c;
    if (typeof c === 'string' && c.trim() !== '' && !Number.isNaN(Number(c))) return Number(c);
  }
  return undefined;
}

function create(deps: IntegrationDeps): RunningIntegration {
  const config = deps.config as TitsConfig;
  let ws: WebSocket | null = null;
  let connected = false;
  let running = false;
  let reconnectTimer: NodeJS.Timeout | null = null;

  function handleMessage(raw: Buffer) {
    let msg: TitsRawMessage;
    try {
      const parsed: unknown = JSON.parse(raw.toString());
      if (typeof parsed !== 'object' || parsed === null) return;
      msg = parsed as TitsRawMessage;
    } catch {
      // Not JSON, or malformed — ignore rather than crash the integration.
      return;
    }

    if (!looksLikeDonationEvent(msg)) return;

    const data = (msg.data ?? {}) as Record<string, unknown>;
    const amount = pickNumber(data.amount, msg.amount, data.value, msg.value, data.donationAmount);
    const name =
      pickString(data.name, data.username, data.from, msg.name, msg.username) ?? 'unknown';
    const message = pickString(data.message, data.text, msg.message);

    void deps.publish({
      platform: TITS_PLATFORM,
      type: 'donation',
      source: { userId: name, username: name, displayName: name },
      data: { amount, message },
      raw: msg,
    });
  }

  function connect() {
    const url = config.url ?? DEFAULT_URL;
    const socket = new WebSocket(url, { maxPayload: MAX_PAYLOAD_BYTES });
    ws = socket;
    socket.on('open', () => {
      connected = true;
    });
    socket.on('message', (raw: Buffer) => {
      try {
        handleMessage(raw);
      } catch (err) {
        // A malformed/unexpected message should never take the whole
        // integration down — log and keep listening.
        log.error('tits message handling failed', { error: (err as Error).message });
      }
    });
    socket.on('close', () => {
      connected = false;
      ws = null;
      // T.I.T.S. (or the streamer's PC) restarting is routine, not
      // exceptional — without this the integration stays dead until the
      // whole service restarts, same reasoning as obs.ts.
      if (running) reconnectTimer = setTimeout(connect, RECONNECT_DELAY_MS);
    });
    socket.on('error', (err: Error) => {
      log.error('tits socket error', { error: err.message });
    });
  }

  return {
    name: 'tits',
    async enable() {
      running = true;
      connect();
    },
    async disable() {
      running = false;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      ws?.close();
      ws = null;
      connected = false;
    },
    isConnected() {
      return connected;
    },
  };
}

export const titsModule: IntegrationModule = {
  name: 'tits',
  configSchema: {
    type: 'object',
    properties: { url: { type: 'string' } },
  },
  create,
};
