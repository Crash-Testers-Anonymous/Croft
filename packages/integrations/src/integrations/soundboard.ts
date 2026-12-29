/** The Soundboard app (Crash-Testers-Anonymous/soundboard): sounds on a PC with an output of its own. */
import { createLogger } from '@streamtool/shared';
import { WebSocket } from 'ws';
import type {
  ActionStepResult,
  IntegrationDeps,
  IntegrationModule,
  RunningIntegration,
} from '../types.js';

const log = createLogger('integrations');
const RECONNECT_MS = 5_000;
const ANSWER_MS = 5_000;
/** Two of the app's own pings: without one its computer went to sleep, or lost the network. */
const SILENCE_MS = 65_000;

function create(deps: IntegrationDeps): RunningIntegration {
  let address = '';
  let socket: WebSocket | null = null;
  let running = false;
  /** The app sends its state to whoever has the right token, and to nobody else. */
  let accepted = false;
  let retry: NodeJS.Timeout | undefined;
  let silence: NodeJS.Timeout | undefined;
  let lastId = 0;
  const waiting = new Map<string, (result: ActionStepResult) => void>();

  function gone(): void {
    socket = null;
    accepted = false;
    for (const done of waiting.values()) done({ ok: false, error: 'the soundboard went away' });
  }

  function connect(): void {
    const ws = new WebSocket(address, { maxPayload: 1024 * 1024, handshakeTimeout: 10_000 });
    socket = ws;
    const heard = () => {
      clearTimeout(silence);
      silence = setTimeout(() => ws.terminate(), SILENCE_MS);
    };
    ws.on('open', heard);
    ws.on('ping', heard);
    ws.on('message', (raw) => {
      heard();
      let message: { event?: unknown; id?: unknown; status?: unknown; error?: unknown };
      try {
        message = JSON.parse(String(raw));
      } catch {
        return;
      }
      if (message?.event && socket === ws) accepted = true;
      waiting.get(String(message?.id))?.(
        message.status === 'ok' ? { ok: true } : { ok: false, error: String(message.error) },
      );
    });
    // Never the address: it has the token in it.
    ws.on('error', (err) => log.warn('soundboard connection failed', { error: err.message }));
    ws.on('close', () => {
      clearTimeout(silence);
      // One that was replaced meanwhile has nothing to say any more.
      if (socket !== ws) return;
      gone();
      if (running) retry = setTimeout(connect, RECONNECT_MS);
    });
  }

  function ask(body: Record<string, unknown>): Promise<ActionStepResult> {
    const ws = socket;
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      return Promise.resolve({ ok: false, error: 'the soundboard is not connected' });
    }
    const id = `croft-${++lastId}`;
    return new Promise((resolve) => {
      const timer = setTimeout(
        () => finish({ ok: false, error: 'the soundboard did not answer' }),
        ANSWER_MS,
      );
      const finish = (result: ActionStepResult) => {
        clearTimeout(timer);
        waiting.delete(id);
        resolve(result);
      };
      waiting.set(id, finish);
      ws.send(JSON.stringify({ ...body, id }));
    });
  }

  return {
    name: 'soundboard',
    async enable() {
      // Read here: a change on the dashboard switches this off and on again.
      address = String((deps.config as { address?: string }).address ?? '').trim();
      if (!/^wss?:\/\//.test(address)) return;
      running = true;
      connect();
    },
    async disable() {
      running = false;
      clearTimeout(retry);
      const old = socket;
      gone();
      old?.terminate();
    },
    isConnected: () => accepted,
    async handleCommand(type, payload) {
      if (type === 'soundboard.stop') return ask({ request: 'StopAll' });
      if (type === 'soundboard.mute') {
        const { muted } = payload;
        return ask({ request: 'Mute', ...(typeof muted === 'boolean' ? { muted } : {}) });
      }
      const sound = String(payload.sound ?? '').trim();
      return sound ? ask({ request: 'Play', sound }) : { ok: false, error: 'no sound given' };
    },
  };
}

export const soundboardModule: IntegrationModule = {
  name: 'soundboard',
  configSchema: {
    type: 'object',
    properties: { address: { type: 'string' } },
    required: ['address'],
  },
  commandTypes: ['soundboard.play', 'soundboard.stop', 'soundboard.mute'],
  secretFields: ['address'],
  create,
};
