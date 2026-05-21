/**
 * OBS WebSocket integration (bidirectional), obs-websocket v5 protocol via
 * obs-websocket-js. Inbound scene/source/stream-state changes are
 * republished as StreamEvents; outbound obs.command dispatches call OBS's
 * request API directly.
 */
import OBSWebSocket from 'obs-websocket-js';
import type {
  ActionStepResult,
  IntegrationDeps,
  IntegrationModule,
  RunningIntegration,
} from '../types.js';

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

function create(deps: IntegrationDeps): RunningIntegration {
  const config = deps.config as ObsConfig;
  const obs = new OBSWebSocket();
  let connected = false;

  obs.on('CurrentProgramSceneChanged', (data) => {
    void deps.publish({
      platform: 'obs',
      type: 'obs.scene.change',
      source: { userId: 'obs', username: 'obs', displayName: 'OBS' },
      data: { kind: 'scene', sceneName: data.sceneName },
    });
  });
  obs.on('SceneItemEnableStateChanged', (data) => {
    void deps.publish({
      platform: 'obs',
      type: 'obs.scene.change',
      source: { userId: 'obs', username: 'obs', displayName: 'OBS' },
      data: {
        kind: 'source',
        sceneItemId: data.sceneItemId,
        sceneName: data.sceneName,
        enabled: data.sceneItemEnabled,
      },
    });
  });
  obs.on('StreamStateChanged', (data) => {
    void deps.publish({
      platform: 'obs',
      type: 'obs.scene.change',
      source: { userId: 'obs', username: 'obs', displayName: 'OBS' },
      data: { kind: 'stream', outputActive: data.outputActive, outputState: data.outputState },
    });
  });
  obs.on('ConnectionClosed', () => {
    connected = false;
  });

  return {
    name: 'obs',
    async enable() {
      if (!config.url) return;
      await obs.connect(config.url, config.password);
      connected = true;
    },
    async disable() {
      await obs.disconnect();
      connected = false;
    },
    isConnected() {
      return connected;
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
