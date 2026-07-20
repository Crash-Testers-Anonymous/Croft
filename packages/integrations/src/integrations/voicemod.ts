/**
 * Voicemod integration (command-dispatch only). Talks Voicemod's official
 * local WebSocket API (default ws://localhost:59129/v1) — real-time voice
 * changer desktop app that exposes voice selection and soundboard control
 * to other local apps. Unlike VTube Studio's dynamic per-plugin token
 * issuance, Voicemod's handshake is a single `registerClient` call carrying
 * a `clientKey` obtained from Voicemod's Settings → Voicemod SDK/Websocket
 * API screen — there's nothing to request/persist ourselves, so this
 * module has no analogue to vtubestudio.ts's AuthenticationTokenRequest
 * dance. This is outbound-only (no StreamEvents published): a chat command
 * like `!voice robot` triggers a voice change, there's no inbound event
 * this app cares about subscribing to.
 *
 * VERIFY AGAINST A REAL INSTANCE — the action/message names below
 * (`registerClient`, `getVoices`, `loadVoice`, `unloadVoice`,
 * `toggleVoiceChanger`, `playMeme`) and the request/response envelope
 * shape (`{ action, id, payload }` in, mirrored `actionType`/`payload` +
 * an ack `ok`/`error` field out) reflect my best understanding of
 * Voicemod's published Websocket API reference, not a confirmed capture
 * against a running Voicemod instance. Confirm exact field names, the
 * default port/path, and the registerClient handshake shape before
 * treating this as production-solid.
 */
import { randomUUID } from 'node:crypto';
import { createLogger } from '@streamtool/shared';
import { WebSocket } from 'ws';
import type {
  ActionStepResult,
  IntegrationDeps,
  IntegrationModule,
  RunningIntegration,
} from '../types.js';

const log = createLogger('integrations');

interface VoicemodConfig {
  url?: string;
  clientKey?: string;
}

const RECONNECT_DELAY_MS = 5000;
const REQUEST_TIMEOUT_MS = 5000;

interface VoicemodMessage {
  action: string;
  id: string;
  payload?: Record<string, unknown>;
}

interface PendingRequest {
  resolve: (data: Record<string, unknown>) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

// Voicemod commands this module accepts via handleCommand, mapped to the
// underlying Voicemod API action name. `selectVoice` and `unloadVoice`
// are confident-ish (voice load/unload is the core documented feature);
// `toggleVoiceChanger` and `playSound` are plausible but need verification
// against the real API reference — see file header.
const COMMAND_TO_ACTION: Record<string, string> = {
  selectVoice: 'loadVoice',
  unloadVoice: 'unloadVoice',
  toggleVoiceChanger: 'toggleVoiceChanger',
  playSound: 'playMeme',
};

function create(deps: IntegrationDeps): RunningIntegration {
  const config = deps.config as VoicemodConfig;
  let ws: WebSocket | null = null;
  let connected = false;
  let running = false;
  let reconnectTimer: NodeJS.Timeout | null = null;
  const pending = new Map<string, PendingRequest>();

  function settleAllPending(err: Error) {
    for (const [id, req] of pending) {
      clearTimeout(req.timer);
      req.reject(err);
      pending.delete(id);
    }
  }

  function send(
    action: string,
    payload?: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    return new Promise((resolve, reject) => {
      if (!ws || ws.readyState !== WebSocket.OPEN) {
        reject(new Error('Voicemod not connected'));
        return;
      }
      const id = randomUUID();
      const timer = setTimeout(() => {
        if (pending.delete(id)) reject(new Error(`Voicemod request "${action}" timed out`));
      }, REQUEST_TIMEOUT_MS);
      pending.set(id, { resolve, reject, timer });
      const message: VoicemodMessage = { action, id, payload };
      ws.send(JSON.stringify(message));
    });
  }

  async function registerClient() {
    if (!config.clientKey) {
      throw new Error('Voicemod clientKey not configured');
    }
    const resp = await send('registerClient', { clientKey: config.clientKey });
    if (resp.ok === false) {
      throw new Error(`Voicemod registerClient failed: ${resp.error ?? 'unknown reason'}`);
    }
  }

  function connect() {
    const url = config.url ?? 'ws://localhost:59129/v1';
    const socket = new WebSocket(url);
    ws = socket;
    socket.on('open', () => {
      void registerClient()
        .then(() => {
          connected = true;
        })
        .catch((err) => log.error('voicemod register failed', { error: err.message }));
    });
    socket.on('message', (raw: Buffer) => {
      let msg: { id?: string; payload?: Record<string, unknown> };
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        return;
      }
      const waiter = msg.id ? pending.get(msg.id) : undefined;
      if (waiter && msg.id) {
        clearTimeout(waiter.timer);
        pending.delete(msg.id);
        waiter.resolve(msg.payload ?? {});
      }
      // No inbound events to handle otherwise — this integration is
      // outbound/command-only.
    });
    socket.on('close', () => {
      connected = false;
      ws = null;
      settleAllPending(new Error('Voicemod connection closed'));
      if (running) reconnectTimer = setTimeout(connect, RECONNECT_DELAY_MS);
    });
    socket.on('error', (err: Error) => {
      log.error('voicemod socket error', { error: err.message });
    });
  }

  return {
    name: 'voicemod',
    async enable() {
      if (!config.clientKey) return;
      running = true;
      connect();
    },
    async disable() {
      running = false;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      settleAllPending(new Error('Voicemod integration disabled'));
      ws?.close();
      ws = null;
      connected = false;
    },
    isConnected() {
      return connected;
    },
    async handleCommand(_type, payload): Promise<ActionStepResult> {
      const command = payload.command as string;
      const action = COMMAND_TO_ACTION[command];
      if (!action) return { ok: false, error: `unsupported voicemod command "${command}"` };
      if (!connected) return { ok: false, error: 'Voicemod not connected' };
      try {
        const requestPayload = { ...payload };
        delete requestPayload.command;
        // Accept either voiceId or voiceName from the dashboard/action config —
        // Voicemod's real API likely wants one specific key here (voiceID per
        // some published examples); verify against the actual reference.
        const output = await send(action, requestPayload);
        return { ok: true, output };
      } catch (err) {
        return { ok: false, error: (err as Error).message };
      }
    },
  };
}

export const voicemodModule: IntegrationModule = {
  name: 'voicemod',
  configSchema: {
    type: 'object',
    properties: { url: { type: 'string' }, clientKey: { type: 'string' } },
  },
  commandTypes: ['voicemod.command'],
  secretFields: ['clientKey'],
  create,
};
