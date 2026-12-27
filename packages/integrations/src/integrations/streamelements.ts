/**
 * StreamElements integration — outbound Socket.IO connection to StreamElements' official
 * realtime API (https://github.com/StreamElements/api-docs/blob/main/docs/Websockets.md),
 * authenticated with the streamer's JWT (Account Settings → Channels → "Show secrets" on
 * https://streamelements.com/dashboard/account/channels). Replaces an earlier inbound-webhook
 * design: the streamer used to configure a StreamElements "Custom Webhook" pointing back at this
 * service with a self-chosen shared secret — simpler for us, but the JWT model needs nothing
 * exposed publicly and nothing configured on StreamElements' side beyond pasting one token here.
 *
 * Scope is tips/donations only — StreamElements also emits follow/subscriber/cheer, but this app
 * gets those from each platform's own official API (Twitch EventSub etc.) already, and StreamElements
 * relaying a second copy of the same event would double-fire everything downstream.
 */
import { createLogger } from '@streamtool/shared';
import { io, type Socket } from 'socket.io-client';
import { syntheticUserId } from '../identity.js';
import type { IntegrationDeps, IntegrationModule, RunningIntegration } from '../types.js';
import { isDuplicateDelivery, payloadDedupeKey } from '../webhook-dedupe.js';

const log = createLogger('integrations');

interface StreamElementsConfig {
  jwt?: string;
}

const REALTIME_URL = 'https://realtime.streamelements.com';
const DEDUPE_TTL_SECONDS = 24 * 60 * 60;
const RECONNECT_DELAY_MS = 5000;

interface SEEventMessage {
  type?: string;
  data?: Record<string, unknown>;
}

function create(deps: IntegrationDeps): RunningIntegration {
  const config = deps.config as StreamElementsConfig;
  let socket: Socket | null = null;
  let connected = false;
  let running = false;
  let reconnectTimer: NodeJS.Timeout | null = null;
  let lastError: string | null = null;

  // Same single-choke-point guard as obs.ts — socket.io's own client already retries
  // transport-level drops internally, but 'unauthorized' (a bad/expired JWT) is not a transport
  // drop it will ever recover from on its own, so that path needs an explicit scheduled retry
  // here. Guarding on reconnectTimer already being set keeps a burst of 'disconnect'+'unauthorized'
  // from the same failure scheduling more than one retry.
  function scheduleReconnect(): void {
    if (!running || reconnectTimer) return;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      connect();
    }, RECONNECT_DELAY_MS);
  }

  function teardownSocket(): void {
    if (!socket) return;
    socket.removeAllListeners();
    socket.close();
    socket = null;
  }

  function connect(): void {
    teardownSocket();
    const s = io(REALTIME_URL, { transports: ['websocket'] });
    socket = s;

    s.on('connect', () => {
      s.emit('authenticate', { method: 'jwt', token: config.jwt });
    });

    s.on('authenticated', () => {
      connected = true;
      lastError = null;
    });

    s.on('unauthorized', (err: { message?: string } | undefined) => {
      connected = false;
      lastError = err?.message || 'authentication rejected (check the JWT)';
      log.error('streamelements authentication failed', { error: lastError });
      scheduleReconnect();
    });

    s.on('disconnect', (reason: string) => {
      connected = false;
      lastError = reason || 'disconnected';
      scheduleReconnect();
    });

    s.on('connect_error', (err: Error) => {
      connected = false;
      lastError = err.message || 'connection failed (no further detail from StreamElements)';
      scheduleReconnect();
    });

    s.on('event', (msg: SEEventMessage) => {
      void handleEvent(msg);
    });
  }

  async function handleEvent(msg: SEEventMessage): Promise<void> {
    // 'tip' is StreamElements' event name for both native tips and third-party donation
    // providers routed through them (PayPal, etc.) — everything else (follow/subscriber/cheer/
    // host/raid) is intentionally ignored, see the file header.
    if (msg.type !== 'tip') return;
    const data = msg.data ?? {};
    const naturalId = data._id ?? data.id ?? data.donationId ?? data.tipId;
    const dedupeId = naturalId
      ? String(naturalId)
      : payloadDedupeKey([
          msg.type,
          data.username as string | undefined,
          data.amount as number | undefined,
          data.currency as string | undefined,
          data.message as string | undefined,
        ]);
    if (await isDuplicateDelivery(deps.redis, 'streamelements', dedupeId, DEDUPE_TTL_SECONDS)) {
      return;
    }
    const username = String(data.username ?? 'unknown');
    const userId = data.userId ? String(data.userId) : syntheticUserId(username);
    await deps
      .publish({
        platform: 'streamelements',
        type: 'donation',
        source: {
          userId,
          username,
          displayName: String(data.displayName ?? username),
        },
        data: {
          messageId: naturalId ? String(naturalId) : undefined,
          amount: data.amount,
          currency: data.currency,
          message: data.message,
        },
        raw: msg,
      })
      .catch((err) => log.error('failed to publish streamelements donation event', { error: err }));
  }

  return {
    name: 'streamelements',
    async enable() {
      if (!config.jwt) {
        lastError = 'no JWT configured';
        return;
      }
      running = true;
      connect();
    },
    async disable() {
      running = false;
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      teardownSocket();
      connected = false;
    },
    isConnected() {
      return connected;
    },
    lastError() {
      return connected ? null : lastError;
    },
  };
}

export const streamElementsModule: IntegrationModule = {
  name: 'streamelements',
  configSchema: {
    type: 'object',
    properties: { jwt: { type: 'string' } },
    required: ['jwt'],
  },
  secretFields: ['jwt'],
  create,
};
