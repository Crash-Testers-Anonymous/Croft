/**
 * VTube Studio integration (bidirectional). Talks the official VTS WebSocket
 * JSON API (default ws://localhost:8001) directly — there's no maintained
 * Node client for it, but the protocol is small: every request/response
 * carries a requestID we correlate ourselves, and a one-time
 * AuthenticationTokenRequest yields a token we persist so future connects
 * skip VTS's "allow this plugin?" popup.
 * https://github.com/DenchiSoft/VTubeStudio
 */
import { randomUUID } from 'node:crypto';
import { WebSocket } from 'ws';
import { encryptFields, upsertIntegrationRow } from '../config.js';
import type {
  ActionStepResult,
  IntegrationDeps,
  IntegrationModule,
  RunningIntegration,
} from '../types.js';

interface VtsConfig {
  url?: string;
  authToken?: string;
}

const PLUGIN_NAME = 'streamtool';
const PLUGIN_DEVELOPER = 'streamtool';
const RECONNECT_DELAY_MS = 5000;

interface VtsMessage {
  apiName: 'VTubeStudioPublicAPI';
  apiVersion: '1.0';
  requestID: string;
  messageType: string;
  data?: Record<string, unknown>;
}

function create(deps: IntegrationDeps): RunningIntegration {
  const config = deps.config as VtsConfig;
  let ws: WebSocket | null = null;
  let connected = false;
  let running = false;
  let reconnectTimer: NodeJS.Timeout | null = null;
  const pending = new Map<
    string,
    { resolve: (data: Record<string, unknown>) => void; reject: (err: Error) => void }
  >();

  function send(
    messageType: string,
    data?: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    return new Promise((resolve, reject) => {
      if (!ws || ws.readyState !== WebSocket.OPEN) {
        reject(new Error('VTube Studio not connected'));
        return;
      }
      const requestID = randomUUID();
      pending.set(requestID, { resolve, reject });
      const message: VtsMessage = {
        apiName: 'VTubeStudioPublicAPI',
        apiVersion: '1.0',
        requestID,
        messageType,
        data,
      };
      ws.send(JSON.stringify(message));
      setTimeout(() => {
        if (pending.delete(requestID)) reject(new Error(`VTS request "${messageType}" timed out`));
      }, 5000);
    });
  }

  async function authenticate() {
    let token = config.authToken;
    if (!token) {
      const resp = await send('AuthenticationTokenRequest', {
        pluginName: PLUGIN_NAME,
        pluginDeveloper: PLUGIN_DEVELOPER,
      });
      token = resp.authenticationToken as string;
      config.authToken = token;
      await upsertIntegrationRow(deps.db, 'vtubestudio', {
        config: encryptFields({ authToken: token }, ['authToken']),
      });
    }
    const authResp = await send('AuthenticationRequest', {
      pluginName: PLUGIN_NAME,
      pluginDeveloper: PLUGIN_DEVELOPER,
      authenticationToken: token,
    });
    if (!authResp.authenticated) {
      throw new Error(`VTS authentication failed: ${authResp.reason ?? 'unknown reason'}`);
    }
  }

  async function subscribeToEvents() {
    for (const eventName of [
      'ModelLoadedEvent',
      'HotkeyTriggeredEvent',
      'TrackingStatusChangedEvent',
    ]) {
      await send('EventSubscriptionRequest', { eventName, subscribe: true });
    }
  }

  function handleEvent(msg: { messageType: string; data?: Record<string, unknown> }) {
    const data = msg.data ?? {};
    const source = { userId: 'vtubestudio', username: 'vtubestudio', displayName: 'VTube Studio' };
    switch (msg.messageType) {
      case 'ModelLoadedEvent':
        void deps.publish({
          platform: 'vtubestudio',
          type: 'vtubestudio.model.change',
          source,
          data,
        });
        return;
      case 'HotkeyTriggeredEvent':
        void deps.publish({
          platform: 'vtubestudio',
          type: 'vtubestudio.hotkey.trigger',
          source,
          data,
        });
        return;
      case 'TrackingStatusChangedEvent': {
        const found = Boolean(data.faceFound);
        void deps.publish({
          platform: 'vtubestudio',
          type: found ? 'vtubestudio.tracking.found' : 'vtubestudio.tracking.lost',
          source,
          data,
        });
        return;
      }
      default:
      // not an event we subscribed to
    }
  }

  function connect() {
    const url = config.url ?? 'ws://localhost:8001';
    const socket = new WebSocket(url);
    ws = socket;
    socket.on('open', () => {
      void authenticate()
        .then(() => subscribeToEvents())
        .then(() => {
          connected = true;
        })
        .catch((err) => console.error('[integrations] vtubestudio auth failed:', err.message));
    });
    socket.on('message', (raw: Buffer) => {
      let msg: { requestID?: string; messageType: string; data?: Record<string, unknown> };
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        return;
      }
      const waiter = msg.requestID ? pending.get(msg.requestID) : undefined;
      if (waiter && msg.requestID) {
        pending.delete(msg.requestID);
        waiter.resolve(msg.data ?? {});
        return;
      }
      handleEvent(msg);
    });
    socket.on('close', () => {
      connected = false;
      ws = null;
      if (running) reconnectTimer = setTimeout(connect, RECONNECT_DELAY_MS);
    });
    socket.on('error', (err: Error) => {
      console.error('[integrations] vtubestudio socket error:', err.message);
    });
  }

  const COMMAND_TO_REQUEST: Record<string, string> = {
    TriggerHotkey: 'HotkeyTriggerRequest',
    InjectParameterData: 'InjectParameterDataRequest',
    SetCurrentModel: 'ModelLoadRequest',
    MoveModel: 'MoveModelRequest',
  };

  return {
    name: 'vtubestudio',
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
    async handleCommand(_type, payload): Promise<ActionStepResult> {
      const command = payload.command as string;
      const requestType = COMMAND_TO_REQUEST[command];
      if (!requestType) return { ok: false, error: `unsupported vtubestudio command "${command}"` };
      try {
        const requestData = { ...payload };
        delete requestData.command;
        const output = await send(requestType, requestData);
        return { ok: true, output };
      } catch (err) {
        return { ok: false, error: (err as Error).message };
      }
    },
  };
}

export const vtubeStudioModule: IntegrationModule = {
  name: 'vtubestudio',
  configSchema: {
    type: 'object',
    properties: { url: { type: 'string' }, authToken: { type: 'string' } },
  },
  commandTypes: ['vtubestudio.command'],
  secretFields: ['authToken'],
  create,
};
