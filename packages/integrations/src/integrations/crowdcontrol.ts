/**
 * Crowd Control (crowdcontrol.live) integration — read-only, via their public
 * PubSub WebSocket (wss://pubsub.crowdcontrol.live/, documented at
 * https://developer.crowdcontrol.live/sockets/index.html). That WebSocket is
 * explicitly documented as available to third-party streaming tools (their
 * own docs name streamer.bot and donation-goal overlays as examples), not
 * just game engines embedding the SDK — the piece this codebase actually
 * needs ("tell me when a viewer triggered an effect") requires no OAuth
 * Application/game-pack approval at all: subscribing to a streamer's public
 * `pub/<ccUID>` topic (their Crowd Control account ID) is unauthenticated,
 * same as any anonymous viewer's browser would do. Only the `prv` domain
 * (monetization detail — price, revenue split) and session-management RPCs
 * (starting/ending a session, reporting effect success/failure — those are
 * for GAMES actually applying effects) need an OAuth Application token and
 * Warp World's manual approval; this integration deliberately stays out of
 * that territory since it's not applying effects, just reporting that one
 * was triggered.
 *
 * This is distinct enough from the generic websocket-client connector to
 * warrant its own module: the URL is fixed (not streamer-configured), the
 * connection requires a post-open `subscribe` handshake before any events
 * arrive (the generic connector only ever listens, it never sends), and
 * Crowd Control's docs call out specific keepalive/reconnect requirements
 * (ping every ~9 minutes to avoid a 10-minute idle disconnect, and a
 * proactive reconnect before the ~2-hour connection lifetime expires, since
 * their docs note the close event "is not always properly emitted" at that
 * point) that the generic connector has no support for.
 */
import { createLogger } from '@streamtool/shared';
import { WebSocket } from 'ws';
import type { IntegrationDeps, IntegrationModule, RunningIntegration } from '../types.js';

const log = createLogger('integrations');

const PUBSUB_URL = 'wss://pubsub.crowdcontrol.live/';
const USER_AGENT = 'croft-integrations (+https://github.com/Crash-Testers-Anonymous/Croft)';

const PING_INTERVAL_MS = 9 * 60 * 1000; // docs: send a ping ~9 min after the last message, or the socket is dropped at 10 min idle
const PONG_TIMEOUT_MS = 15_000; // docs: reconnect if no pong within 15s of a ping
const PROACTIVE_RECONNECT_MS = 110 * 60 * 1000; // docs: socket dies ~2h after connecting, close isn't always emitted — reconnect proactively before then
const RECONNECT_DELAY_MS = 5000;

interface CrowdControlConfig {
  /** The streamer's Crowd Control User ID, e.g. "ccuid-01gyb4k468pg3zn56ve3hx3qbg" — found via
   * the Crowd Control desktop app / Interact Link, not a secret (the same ID is embedded in the
   * public Interact Link the streamer already shares with viewers). */
  ccUID?: string;
}

interface CrowdControlProfile {
  ccUID?: string;
  name?: string;
  originID?: string;
  profile?: string;
  image?: string;
}

interface CrowdControlEffect {
  effectID?: string;
  name?: string | { public: string; sort?: string };
  type?: string;
  description?: string;
  category?: string[];
}

interface CrowdControlEffectRequestPayload {
  effect?: CrowdControlEffect;
  target?: CrowdControlProfile;
  requester?: CrowdControlProfile;
  origin?: CrowdControlProfile;
  sourceDetails?: { type?: string } & Record<string, unknown>;
  quantity?: number;
  requestID?: string;
  timestamp?: number;
}

interface CrowdControlMessage {
  domain?: string;
  type?: string;
  payload?: unknown;
}

function effectName(effect: CrowdControlEffect | undefined): string {
  if (!effect?.name) return effect?.effectID ?? 'unknown';
  return typeof effect.name === 'string' ? effect.name : effect.name.public;
}

/**
 * Parses one inbound PubSub message and — if it's a `pub`-domain
 * `effect-request` (a viewer's purchase actually landing) — returns the
 * normalized fields for a StreamEvent. Returns null for anything else
 * (subscription acks, other domains/types, effect-success/failure/refund
 * follow-ups that only matter to whatever is actually *applying* effects,
 * which this integration isn't).
 */
export function parseEffectRequest(raw: unknown): {
  source: { userId: string; username: string; displayName: string; avatarUrl?: string };
  data: Record<string, unknown>;
} | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const message = raw as CrowdControlMessage;
  if (message.domain !== 'pub' || message.type !== 'effect-request') return null;
  const payload = message.payload as CrowdControlEffectRequestPayload | undefined;
  if (!payload) return null;

  // requester is who spent the coins; falls back to target (who the effect
  // was aimed at) for the rare anonymous-purchase case where requester is
  // omitted entirely.
  const who = payload.requester ?? payload.target;
  const userId = who?.ccUID ?? who?.originID ?? 'unknown';
  const username = who?.name ?? 'unknown';

  return {
    source: {
      userId,
      username,
      displayName: username,
      avatarUrl: who?.image,
    },
    data: {
      effectId: payload.effect?.effectID,
      effectName: effectName(payload.effect),
      effectType: payload.effect?.type,
      category: payload.effect?.category,
      quantity: payload.quantity ?? 1,
      requestId: payload.requestID,
      sourceType: payload.sourceDetails?.type,
      timestamp: payload.timestamp,
    },
  };
}

function create(deps: IntegrationDeps): RunningIntegration {
  const config = deps.config as CrowdControlConfig;
  let socket: WebSocket | null = null;
  let running = false;
  let connected = false;
  let pingTimer: NodeJS.Timeout | null = null;
  let proactiveReconnectTimer: NodeJS.Timeout | null = null;
  let reconnectTimer: NodeJS.Timeout | null = null;
  let awaitingPong = false;
  let pongTimeoutTimer: NodeJS.Timeout | null = null;

  function clearTimers() {
    if (pingTimer) clearInterval(pingTimer);
    if (proactiveReconnectTimer) clearTimeout(proactiveReconnectTimer);
    if (pongTimeoutTimer) clearTimeout(pongTimeoutTimer);
    pingTimer = null;
    proactiveReconnectTimer = null;
    pongTimeoutTimer = null;
    awaitingPong = false;
  }

  function scheduleReconnect() {
    if (!running) return;
    reconnectTimer = setTimeout(connect, RECONNECT_DELAY_MS);
  }

  function startKeepalive() {
    pingTimer = setInterval(() => {
      if (!socket || socket.readyState !== WebSocket.OPEN) return;
      awaitingPong = true;
      socket.send(JSON.stringify({ action: 'ping' }));
      pongTimeoutTimer = setTimeout(() => {
        if (awaitingPong) socket?.terminate();
      }, PONG_TIMEOUT_MS);
    }, PING_INTERVAL_MS);
    // The docs warn the connection can die ~2h in without a close event —
    // force a clean reconnect a little before that so this doesn't silently
    // go dark until something else notices.
    proactiveReconnectTimer = setTimeout(() => {
      socket?.close();
    }, PROACTIVE_RECONNECT_MS);
  }

  function connect() {
    if (!config.ccUID) return;
    const ws = new WebSocket(PUBSUB_URL, { headers: { 'User-Agent': USER_AGENT } });
    socket = ws;

    ws.on('open', () => {
      connected = true;
      ws.send(JSON.stringify({ action: 'subscribe', data: { topics: [`pub/${config.ccUID}`] } }));
      startKeepalive();
    });

    ws.on('message', (raw: Buffer) => {
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw.toString());
      } catch {
        return;
      }
      const message = parsed as CrowdControlMessage;
      if (message.type === 'pong') {
        awaitingPong = false;
        return;
      }
      if (message.domain === 'direct' && message.type === 'bad-request') {
        log.error('crowdcontrol bad-request', { payload: message.payload });
        return;
      }
      const parsedEffect = parseEffectRequest(parsed);
      if (!parsedEffect) return;
      deps
        .publish({
          platform: 'crowdcontrol',
          type: 'crowdcontrol.effect',
          source: parsedEffect.source,
          data: parsedEffect.data,
          raw: parsed,
        })
        .catch((err) => log.error('failed to publish crowdcontrol.effect event', { error: err }));
    });

    ws.on('close', () => {
      connected = false;
      socket = null;
      clearTimers();
      scheduleReconnect();
    });

    ws.on('error', (err: Error) => {
      log.error('crowdcontrol socket error', { error: err.message });
    });
  }

  return {
    name: 'crowdcontrol',
    async enable() {
      if (!config.ccUID) return;
      running = true;
      connect();
    },
    async disable() {
      running = false;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      clearTimers();
      socket?.close();
      socket = null;
      connected = false;
    },
    isConnected() {
      return connected;
    },
  };
}

export const crowdcontrolModule: IntegrationModule = {
  name: 'crowdcontrol',
  configSchema: {
    type: 'object',
    properties: { ccUID: { type: 'string' } },
    required: ['ccUID'],
  },
  create,
};
