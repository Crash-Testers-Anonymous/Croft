/**
 * OBS WebSocket integration (bidirectional), obs-websocket v5 protocol via
 * obs-websocket-js. Inbound scene/source/stream-state changes are
 * republished as StreamEvents; outbound obs.command dispatches call OBS's
 * request API directly.
 */
import { createLogger } from '@streamtool/shared';
import OBSWebSocket from 'obs-websocket-js';
import type {
  ActionStepResult,
  IntegrationDeps,
  IntegrationModule,
  RunningIntegration,
} from '../types.js';

const log = createLogger('integrations');

interface ObsConfig {
  url?: string;
  password?: string;
}

const SUPPORTED_ACTIONS = [
  'SetCurrentProgramScene',
  'SetSceneItemEnabled',
  'StartStream',
  'StopStream',
  'StartRecord',
  'StopRecord',
] as const;
type ObsAction = (typeof SUPPORTED_ACTIONS)[number];

const RECONNECT_DELAY_MS = 5000;

function create(deps: IntegrationDeps): RunningIntegration {
  const config = deps.config as ObsConfig;
  const obs = new OBSWebSocket();
  let connected = false;
  let running = false;
  let reconnectTimer: NodeJS.Timeout | null = null;
  let lastError: string | null = null;

  obs.on('CurrentProgramSceneChanged', (data) => {
    deps
      .publish({
        platform: 'obs',
        type: 'obs.scene.change',
        source: { userId: 'obs', username: 'obs', displayName: 'OBS' },
        data: { kind: 'scene', sceneName: data.sceneName },
      })
      .catch((err) => log.error('failed to publish obs.scene.change event', { error: err }));
  });
  obs.on('SceneItemEnableStateChanged', (data) => {
    deps
      .publish({
        platform: 'obs',
        type: 'obs.scene.change',
        source: { userId: 'obs', username: 'obs', displayName: 'OBS' },
        data: {
          kind: 'source',
          sceneItemId: data.sceneItemId,
          sceneName: data.sceneName,
          enabled: data.sceneItemEnabled,
        },
      })
      .catch((err) => log.error('failed to publish obs.scene.change event', { error: err }));
  });
  obs.on('StreamStateChanged', (data) => {
    deps
      .publish({
        platform: 'obs',
        type: 'obs.scene.change',
        source: { userId: 'obs', username: 'obs', displayName: 'OBS' },
        data: { kind: 'stream', outputActive: data.outputActive, outputState: data.outputState },
      })
      .catch((err) => log.error('failed to publish obs.scene.change event', { error: err }));
  });

  // Single choke point for scheduling a retry. obs-websocket-js's own connect() internally races
  // against the SAME 'ConnectionClosed' event this module also listens to below (see its
  // dist/chunk source: connect() rejects via an internalEventPromise("ConnectionClosed") — it is
  // NOT a separate "drop after connecting" signal, contrary to what an earlier version of this
  // comment claimed). That means a single failed attempt fires BOTH the connect().then() rejection
  // handler AND the 'ConnectionClosed' listener — without this guard, each independently scheduled
  // its own setTimeout(connect, ...), so one failure became two scheduled retries, each of which
  // fails and schedules two more, and so on: an exponential timer/socket pileup that was observed
  // live to OOM-crash this entire service (all 18 integrations, not just OBS) within minutes of
  // OBS being unreachable. Guarding on `reconnectTimer` already being set makes the second call a
  // no-op.
  function scheduleReconnect(): void {
    if (!running || reconnectTimer) return;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      connect();
    }, RECONNECT_DELAY_MS);
  }

  function connect() {
    obs.connect(config.url, config.password).then(
      () => {
        connected = true;
        lastError = null;
      },
      (err: Error) => {
        // err.message is observed to sometimes be an empty string (e.g. a bare connection-refused
        // before the WebSocket handshake produces a real reason) — falling back to a generic
        // message here matters because the Dashboard's Integrations page treats a falsy
        // lastError as "nothing to show," so an empty string would silently swallow the one
        // signal a user has that something is actually wrong.
        lastError = err.message || 'connection failed (no further detail from OBS)';
        log.error('obs connect failed', { error: lastError, url: config.url });
        scheduleReconnect();
      },
    );
  }

  obs.on('ConnectionClosed', (err) => {
    connected = false;
    lastError = err?.message || 'connection closed';
    // OBS restarting is routine, not exceptional — without this the
    // integration stays dead until the whole service restarts.
    scheduleReconnect();
  });

  return {
    name: 'obs',
    async enable() {
      if (!config.url) {
        lastError = 'no URL configured';
        return;
      }
      running = true;
      connect();
    },
    async disable() {
      running = false;
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        // Must null this out, not just clear the timer — scheduleReconnect() treats a non-null
        // reconnectTimer as "already scheduled" and no-ops, so leaving a stale handle here would
        // permanently block every future reconnect after the next enable() (e.g. every config
        // reload via registry.ts's watchForConfigChanges, which disable()s then enable()s the
        // same instance).
        reconnectTimer = null;
      }
      await obs.disconnect();
      connected = false;
    },
    isConnected() {
      return connected;
    },
    lastError() {
      return connected ? null : lastError;
    },
    async handleCommand(_type, payload): Promise<ActionStepResult> {
      const action = payload.action as ObsAction;
      if (!SUPPORTED_ACTIONS.includes(action)) {
        return { ok: false, error: `unsupported obs action "${payload.action}"` };
      }
      if (!connected) return { ok: false, error: 'OBS not connected' };
      try {
        const requestData = { ...payload };
        delete requestData.action;
        const output = await obs.call(action, requestData as never);
        return { ok: true, output };
      } catch (err) {
        return { ok: false, error: (err as Error).message };
      }
    },
  };
}

export const obsModule: IntegrationModule = {
  name: 'obs',
  configSchema: {
    type: 'object',
    properties: { url: { type: 'string' }, password: { type: 'string' } },
    required: ['url'],
  },
  commandTypes: ['obs.command'],
  secretFields: ['password'],
  create,
};
