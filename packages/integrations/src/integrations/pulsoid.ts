/**
 * Pulsoid heart-rate integration. Connects to Pulsoid's real-time WS feed
 * (https://pulsoid.net — wss://dev.pulsoid.net/api/v1/data/real_time) using
 * the streamer's own access token, and republishes as heartrate.update.
 * Pulsoid pushes on every BPM change, which can be several times a second —
 * throttle to at most one emitted event per 5s per the spec, always using
 * the most recent reading rather than an average.
 */
import { createLogger } from '@streamtool/shared';
import type { IntegrationDeps, IntegrationModule, RunningIntegration } from '../types.js';

const log = createLogger('integrations');

interface PulsoidConfig {
  accessToken?: string;
}

const EMIT_INTERVAL_MS = 5000;
const RECONNECT_DELAY_MS = 5000;

function create(deps: IntegrationDeps): RunningIntegration {
  const config = deps.config as PulsoidConfig;
  let ws: import('ws').WebSocket | null = null;
  let reconnectTimer: NodeJS.Timeout | null = null;
  let emitTimer: NodeJS.Timeout | null = null;
  let latestBpm: number | null = null;
  let running = false;

  function connect() {
    if (!config.accessToken) return;
    void import('ws').then(({ WebSocket }) => {
      if (!running) return;
      const socket = new WebSocket(
        `wss://dev.pulsoid.net/api/v1/data/real_time?access_token=${encodeURIComponent(config.accessToken!)}&response_mode=json`,
      );
      ws = socket;
      socket.on('message', (raw: Buffer) => {
        try {
          const parsed = JSON.parse(raw.toString());
          const bpm = parsed?.data?.heartRate;
          if (typeof bpm === 'number') latestBpm = bpm;
        } catch {
          // malformed frame — drop it, next one will still update latestBpm
        }
      });
      socket.on('close', () => {
        ws = null;
        if (running) reconnectTimer = setTimeout(connect, RECONNECT_DELAY_MS);
      });
      socket.on('error', (err: Error) => {
        log.error('pulsoid socket error', { error: err.message });
      });
    });
  }

  return {
    name: 'pulsoid',
    async enable() {
      running = true;
      connect();
      emitTimer = setInterval(() => {
        if (latestBpm !== null) {
          deps
            .publish({
              platform: 'pulsoid',
              type: 'heartrate.update',
              source: { userId: 'streamer', username: 'streamer', displayName: 'streamer' },
              data: { bpm: latestBpm },
            })
            .catch((err) => log.error('failed to publish heartrate.update event', { error: err }));
        }
      }, EMIT_INTERVAL_MS);
    },
    async disable() {
      running = false;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (emitTimer) clearInterval(emitTimer);
      ws?.close();
      ws = null;
    },
    isConnected() {
      return ws !== null;
    },
  };
}

export const pulsoidModule: IntegrationModule = {
  name: 'pulsoid',
  configSchema: {
    type: 'object',
    properties: { accessToken: { type: 'string' } },
    required: ['accessToken'],
  },
  secretFields: ['accessToken'],
  create,
};
