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

  function connect() {
    obs.connect(config.url, config.password).then(
      () => {
        connected = true;
        lastError = null;
      },
      (err: Error) => {
        // obs-websocket-js doesn't emit ConnectionClosed for a failed
        // initial connect attempt, only for a drop after connecting — retry
        // here too, or "OBS wasn't running yet at container start" becomes
        // permanent instead of self-healing once OBS opens.
        //
        // err.message is observed to sometimes be an empty string (e.g. a bare connection-refused
        // before the WebSocket handshake produces a real reason) — falling back to a generic
        // message here matters because the Dashboard's Integrations page treats a falsy
        // lastError as "nothing to show," so an empty string would silently swallow the one
        // signal a user has that something is actually wrong.
        lastError = err.message || 'connection failed (no further detail from OBS)';
        log.error('obs connect failed', { error: lastError, url: config.url });
        if (running) reconnectTimer = setTimeout(connect, RECONNECT_DELAY_MS);
      },
    );
  }

  obs.on('ConnectionClosed', (err) => {
    connected = false;
    lastError = err?.message || 'connection closed';
    // OBS restarting is routine, not exceptional — without this the
    // integration stays dead until the whole service restarts.
    if (running) reconnectTimer = setTimeout(connect, RECONNECT_DELAY_MS);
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
      if (reconnectTimer) clearTimeout(reconnectTimer);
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
