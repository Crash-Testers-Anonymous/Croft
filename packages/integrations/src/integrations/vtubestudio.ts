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
import { createLogger } from '@streamtool/shared';
import { WebSocket } from 'ws';
import { encryptFields, upsertIntegrationRow } from '../config.js';
import type {
  ActionStepResult,
  IntegrationDeps,
  IntegrationModule,
  RunningIntegration,
} from '../types.js';

const log = createLogger('integrations');

interface VtsConfig {
  url?: string;
  authToken?: string;
}

const PLUGIN_NAME = 'streamtool';
const PLUGIN_DEVELOPER = 'streamtool';
const RECONNECT_DELAY_MS = 5000;
const REQUEST_TIMEOUT_MS = 5000;
const MAX_PAYLOAD_BYTES = 5_000_000;
const HEARTBEAT_INTERVAL_MS = 30_000;

interface VtsMessage {
  apiName: 'VTubeStudioPublicAPI';
  apiVersion: '1.0';
  requestID: string;
  messageType: string;
  data?: Record<string, unknown>;
}

interface PendingRequest {
  resolve: (data: Record<string, unknown>) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

function create(deps: IntegrationDeps): RunningIntegration {
  const config = deps.config as VtsConfig;
  let ws: WebSocket | null = null;
  let connected = false;
  let running = false;
  let reconnectTimer: NodeJS.Timeout | null = null;
  let heartbeatTimer: NodeJS.Timeout | null = null;
  let awaitingPong = false;
  const pending = new Map<string, PendingRequest>();

  function settleAllPending(err: Error) {
    for (const [id, req] of pending) {
      clearTimeout(req.timer);
      req.reject(err);
      pending.delete(id);
    }
  }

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
      const timer = setTimeout(() => {
        if (pending.delete(requestID)) reject(new Error(`VTS request "${messageType}" timed out`));
      }, REQUEST_TIMEOUT_MS);
      pending.set(requestID, { resolve, reject, timer });
      const message: VtsMessage = {
        apiName: 'VTubeStudioPublicAPI',
        apiVersion: '1.0',
        requestID,
        messageType,
        data,
      };
      ws.send(JSON.stringify(message));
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
        deps
          .publish({
            platform: 'vtubestudio',
            type: 'vtubestudio.model.change',
            source,
            data,
          })
          .catch((err) =>
            log.error('failed to publish vtubestudio.model.change event', { error: err }),
          );
        return;
      case 'HotkeyTriggeredEvent':
        deps
          .publish({
            platform: 'vtubestudio',
            type: 'vtubestudio.hotkey.trigger',
            source,
            data,
          })
          .catch((err) =>
            log.error('failed to publish vtubestudio.hotkey.trigger event', { error: err }),
          );
        return;
      case 'TrackingStatusChangedEvent': {
        const found = Boolean(data.faceFound);
        deps
          .publish({
            platform: 'vtubestudio',
            type: found ? 'vtubestudio.tracking.found' : 'vtubestudio.tracking.lost',
            source,
            data,
          })
          .catch((err) =>
            log.error('failed to publish vtubestudio tracking event', { error: err }),
          );
        return;
      }
      default:
      // not an event we subscribed to
    }
  }

  function stopHeartbeat() {
    if (heartbeatTimer) clearInterval(heartbeatTimer);
    heartbeatTimer = null;
    awaitingPong = false;
  }

  function startHeartbeat(socket: WebSocket) {
    stopHeartbeat();
    heartbeatTimer = setInterval(() => {
      if (socket.readyState !== WebSocket.OPEN) return;
      if (awaitingPong) {
        // Half-open TCP never fires 'close' on its own — terminating forces
        // it so the reconnect loop below actually runs.
        socket.terminate();
        return;
      }
      awaitingPong = true;
      socket.ping();
    }, HEARTBEAT_INTERVAL_MS);
  }

  function connect() {
    const url = config.url ?? 'ws://localhost:8001';
    const socket = new WebSocket(url, { maxPayload: MAX_PAYLOAD_BYTES });
    ws = socket;
    socket.on('open', () => {
      startHeartbeat(socket);
      void authenticate()
        .then(() => subscribeToEvents())
        .then(() => {
          connected = true;
        })
        .catch((err) => log.error('vtubestudio auth failed', { error: err.message }));
    });
    socket.on('pong', () => {
      awaitingPong = false;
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
        clearTimeout(waiter.timer);
        pending.delete(msg.requestID);
        waiter.resolve(msg.data ?? {});
        return;
      }
      handleEvent(msg);
    });
    socket.on('close', () => {
      connected = false;
      ws = null;
      stopHeartbeat();
      settleAllPending(new Error('VTube Studio connection closed'));
      if (running) reconnectTimer = setTimeout(connect, RECONNECT_DELAY_MS);
    });
    socket.on('error', (err: Error) => {
      log.error('vtubestudio socket error', { error: err.message });
    });
  }

  const COMMAND_TO_REQUEST: Record<string, string> = {
    TriggerHotkey: 'HotkeyTriggerRequest',
    InjectParameterData: 'InjectParameterDataRequest',
    SetCurrentModel: 'ModelLoadRequest',
    MoveModel: 'MoveModelRequest',
    // On or off for sure, where a hotkey only switches to the other one.
    SetExpression: 'ExpressionActivationRequest',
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
      stopHeartbeat();
      settleAllPending(new Error('VTube Studio integration disabled'));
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
        // VTS answers a refusal ("no such expression") like anything else, with an error in it.
        if (output.errorID !== undefined) {
          return { ok: false, error: `VTube Studio: ${output.message ?? output.errorID}` };
        }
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
