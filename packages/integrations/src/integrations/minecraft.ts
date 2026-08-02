/**
 * Minecraft RCON integration (command-dispatch only). RCON
 * (Source-derived Remote Console protocol, the same one Minecraft's
 * server.properties enable-rcon setting turns on) is a simple
 * request/response protocol over a single persistent TCP connection — a
 * streamer's own server, reachable at a configured host/port, in the same
 * "local/self-hosted service this app dispatches commands to" spirit as
 * OBS's WebSocket (see obs.ts). Unlike OBS there is no event stream to
 * subscribe to: RCON is one-directional, request-then-response only, so
 * this integration has no `registerRoutes` and publishes no StreamEvents.
 *
 * Connection lifecycle follows obs.ts's choice (connect once in enable(),
 * reuse the connection, reconnect on drop) rather than reconnecting per
 * command: rcon-client's `Rcon` type keeps one TCP socket open and queues
 * commands through it (see its `maxPending` option, default 1 — "most
 * Minecraft servers can only reliably process one packet at a time" per
 * its own type docs), so opening a fresh connection for every single
 * command would mean paying a TCP-connect + RCON-auth round trip on every
 * dispatched command instead of once — real overhead for something meant
 * to fire from a channel-point redemption or chat command, potentially many
 * times a stream. Kept open and reconnected lazily on failure/drop is both
 * simpler to reason about and the correct match for the protocol's own
 * design (a request/response protocol, but over a connection that's
 * explicitly meant to be held open, not a stateless HTTP-style call).
 */
import { createLogger } from '@streamtool/shared';
import { Rcon } from 'rcon-client';
import type {
  ActionStepResult,
  IntegrationDeps,
  IntegrationModule,
  RunningIntegration,
} from '../types.js';

const log = createLogger('integrations');

interface MinecraftConfig {
  host?: string;
  port?: number;
  password?: string;
}

/** Minecraft's own default RCON port (server.properties' `rcon.port`). */
const DEFAULT_PORT = 25575;
const RECONNECT_DELAY_MS = 5000;

function create(deps: IntegrationDeps): RunningIntegration {
  const config = deps.config as MinecraftConfig;
  let rcon: Rcon | null = null;
  let connected = false;
  let running = false;
  let reconnectTimer: NodeJS.Timeout | null = null;

  function scheduleReconnect() {
    // The Minecraft server restarting (or RCON being briefly unreachable
    // during a world reload) is routine, not exceptional — without this
    // the integration stays dead until the whole service restarts, same
    // reasoning as obs.ts.
    if (running && !reconnectTimer) {
      reconnectTimer = setTimeout(() => {
        reconnectTimer = null;
        connect();
      }, RECONNECT_DELAY_MS);
    }
  }

  function connect() {
    if (!config.host || !config.password) return;
    Rcon.connect({
      host: config.host,
      port: config.port ?? DEFAULT_PORT,
      password: config.password,
    }).then(
      (client) => {
        rcon = client;
        connected = true;
        client.on('end', () => {
          connected = false;
          rcon = null;
          scheduleReconnect();
        });
        client.on('error', (err: Error) => {
          log.error('minecraft rcon socket error', { error: err.message });
        });
      },
      (err: Error) => {
        log.error('minecraft rcon connect failed', { error: err.message });
        scheduleReconnect();
      },
    );
  }

  return {
    name: 'minecraft',
    async enable() {
      if (!config.host || !config.password) return;
      running = true;
      connect();
    },
    async disable() {
      running = false;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      reconnectTimer = null;
      if (rcon) await rcon.end().catch(() => {});
      rcon = null;
      connected = false;
    },
    isConnected() {
      return connected;
    },
    async handleCommand(_type, payload): Promise<ActionStepResult> {
      const command = String(payload.command ?? '').trim();
      if (!command) return { ok: false, error: 'no command given' };
      if (!connected || !rcon) return { ok: false, error: 'Minecraft RCON not connected' };
      try {
        const output = await rcon.send(command);
        return { ok: true, output };
      } catch (err) {
        return { ok: false, error: (err as Error).message };
      }
    },
  };
}

export const minecraftModule: IntegrationModule = {
  name: 'minecraft',
  configSchema: {
    type: 'object',
    properties: {
      host: { type: 'string' },
      port: { type: 'number' },
      password: { type: 'string' },
    },
    required: ['host', 'password'],
  },
  commandTypes: ['minecraft.command'],
  secretFields: ['password'],
  create,
};
