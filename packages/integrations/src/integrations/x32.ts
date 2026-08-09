/**
 * Behringer/Midas X32 (and M32, same protocol) integration — outbound-only OSC control over the
 * console's fixed UDP port 10023 (well-documented, confirmed across every independent X32-OSC
 * implementation — Patrick-Gilles Maillot's widely-cited "Unofficial X32/M32 OSC Remote Protocol"
 * reference, TouchOSC's X32 templates, node-easymidi/node-x32 bridges, QLab's X32 plugin — unlike
 * LiveProfessor's OSC port, which has no fixed default and must be paired manually, this one is
 * safe to default).
 *
 * Supports up to two consoles at once (config.mixers), addressed by name per command — e.g. a
 * front-of-house X32 and a separate stream/broadcast mix X32, which is a common two-console setup
 * this was specifically built to support.
 *
 * Channel mute/fader and scene/cue/snippet recall below are the well-corroborated core of the
 * X32-OSC address space and are used as-is across the ecosystem referenced above with high
 * confidence. FX (effects) rack addressing is NOT included here — the console's actual FX-slot OSC
 * paths (send/return routing per slot, not a simple per-effect on/off) have enough documented
 * variation/ambiguity across sources that guessing here risked sending a command that's a silent
 * no-op on a real console; scene recall is the practical way to "change the effects on stream" in
 * one shot (an X32 scene captures the full channel/FX/routing state, the same role LiveProfessor's
 * Global Snapshots play) — confirm the exact FX-slot paths against a live console before adding
 * per-effect bypass here.
 */
import { createLogger } from '@streamtool/shared';
import osc from 'osc';
import type {
  ActionStepResult,
  IntegrationDeps,
  IntegrationModule,
  RunningIntegration,
} from '../types.js';

const log = createLogger('integrations');

const DEFAULT_PORT = 10023;
const OPEN_TIMEOUT_MS = 5000;

interface X32MixerConfig {
  name: string;
  host: string;
  port?: number;
}

interface X32Config {
  mixers?: X32MixerConfig[];
}

type X32Action =
  | 'ChannelMute'
  | 'ChannelUnmute'
  | 'ChannelFader'
  | 'MainMute'
  | 'MainUnmute'
  | 'MainFader'
  | 'SceneRecall'
  | 'CueRecall'
  | 'SnippetRecall';

/** Zero-pads a channel number into X32-OSC's fixed two-digit channel address segment
 * (`/ch/01`..`/ch/32`) — sending `/ch/4/...` (no leading zero) is a silent no-op on a real
 * console, so this is enforced here rather than left to the caller. */
function channelSegment(n: number): string | null {
  if (!Number.isInteger(n) || n < 1 || n > 32) return null;
  return String(n).padStart(2, '0');
}

function buildMessage(
  action: X32Action,
  payload: Record<string, unknown>,
): { address: string; args: Array<{ type: string; value: unknown }> } | null {
  switch (action) {
    case 'ChannelMute':
    case 'ChannelUnmute': {
      const ch = channelSegment(Number(payload.channel));
      if (!ch) return null;
      // X32's /mix/on is inverted from "muted": 1 = unmuted/on, 0 = muted/off.
      const value = action === 'ChannelUnmute' ? 1 : 0;
      return { address: `/ch/${ch}/mix/on`, args: [{ type: 'i', value }] };
    }
    case 'ChannelFader': {
      const ch = channelSegment(Number(payload.channel));
      const level = Number(payload.level);
      if (!ch || !Number.isFinite(level) || level < 0 || level > 1) return null;
      return { address: `/ch/${ch}/mix/fader`, args: [{ type: 'f', value: level }] };
    }
    case 'MainMute':
    case 'MainUnmute': {
      const value = action === 'MainUnmute' ? 1 : 0;
      return { address: '/main/st/mix/on', args: [{ type: 'i', value }] };
    }
    case 'MainFader': {
      const level = Number(payload.level);
      if (!Number.isFinite(level) || level < 0 || level > 1) return null;
      return { address: '/main/st/mix/fader', args: [{ type: 'f', value: level }] };
    }
    case 'SceneRecall': {
      const index = Number(payload.index);
      if (!Number.isInteger(index) || index < 0 || index > 99) return null;
      return { address: '/-action/goscene', args: [{ type: 'i', value: index }] };
    }
    case 'CueRecall': {
      const index = Number(payload.index);
      if (!Number.isInteger(index) || index < 0 || index > 99) return null;
      return { address: '/-action/gocue', args: [{ type: 'i', value: index }] };
    }
    case 'SnippetRecall': {
      const index = Number(payload.index);
      if (!Number.isInteger(index) || index < 0 || index > 63) return null;
      return { address: '/-action/gosnippet', args: [{ type: 'i', value: index }] };
    }
    default:
      return null;
  }
}

function create(deps: IntegrationDeps): RunningIntegration {
  const config = deps.config as X32Config;
  let port: InstanceType<typeof osc.UDPPort> | null = null;
  let ready = false;

  function mixers(): X32MixerConfig[] {
    return config.mixers ?? [];
  }

  return {
    name: 'x32',
    async enable() {
      if (mixers().length === 0) return;
      // One shared send-only UDP socket for every configured console — X32-OSC has no
      // handshake/auth, each send is just addressed to that console's own host:port.
      const candidate = new osc.UDPPort({ localAddress: '0.0.0.0', localPort: 0 });
      candidate.on('error', (err: Error) =>
        log.error('x32 osc port error', { error: err.message }),
      );
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error(`X32 OSC port did not open within ${OPEN_TIMEOUT_MS}ms`)),
          OPEN_TIMEOUT_MS,
        );
        candidate.once('ready', () => {
          clearTimeout(timer);
          resolve();
        });
        candidate.once('error', (err: Error) => {
          clearTimeout(timer);
          reject(err);
        });
        candidate.open();
      });
      port = candidate;
      ready = true;
    },
    async disable() {
      port?.close();
      port = null;
      ready = false;
    },
    isConnected() {
      return ready;
    },
    async handleCommand(_type, payload): Promise<ActionStepResult> {
      if (!port || !ready) return { ok: false, error: 'X32 integration not connected' };
      const mixerName = String(payload.mixer ?? '');
      const mixer = mixers().find((m) => m.name === mixerName);
      if (!mixer) {
        return {
          ok: false,
          error: `no X32 mixer configured with name "${mixerName}" (configured: ${
            mixers()
              .map((m) => m.name)
              .join(', ') || 'none'
          })`,
        };
      }
      const action = payload.action as X32Action;
      const message = buildMessage(action, payload);
      if (!message) {
        return { ok: false, error: `unsupported or malformed x32 action "${action}"` };
      }
      try {
        port.send(message, mixer.host, mixer.port ?? DEFAULT_PORT);
        return { ok: true };
      } catch (err) {
        return { ok: false, error: (err as Error).message };
      }
    },
  };
}

export const x32Module: IntegrationModule = {
  name: 'x32',
  configSchema: {
    type: 'object',
    properties: {
      mixers: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            name: { type: 'string' },
            host: { type: 'string' },
            port: { type: 'number' },
          },
        },
      },
    },
  },
  commandTypes: ['x32.command'],
  create,
};
