/**
 * OSC integration (bidirectional UDP). One UDP port listens for inbound OSC
 * messages (→ osc.message events); outbound osc.send messages go to any of
 * several configured named targets (host, port, label).
 */
import { UDPPort } from 'osc';
import type {
  ActionStepResult,
  IntegrationDeps,
  IntegrationModule,
  RunningIntegration,
} from '../types.js';

interface OscTarget {
  label: string;
  host: string;
  port: number;
}

interface OscConfig {
  listenPort?: number;
  targets?: OscTarget[];
}

function create(deps: IntegrationDeps): RunningIntegration {
  const config = deps.config as OscConfig;
  let port: UDPPort | null = null;
  let ready = false;

  return {
    name: 'osc',
    async enable() {
      if (!config.listenPort) return;
      port = new UDPPort({ localAddress: '0.0.0.0', localPort: config.listenPort });
      port.on('message', (message: { address: string; args: unknown[] }) => {
        void deps.publish({
          platform: 'osc',
          type: 'osc.message',
          source: { userId: 'osc', username: 'osc', displayName: 'OSC' },
          data: { address: message.address, args: message.args },
        });
      });
      port.on('ready', () => {
        ready = true;
      });
      port.on('error', (err: Error) =>
        console.error('[integrations] osc port error:', err.message),
      );
      await new Promise<void>((resolve) => {
        port?.on('ready', () => resolve());
        port?.open();
      });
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
      if (!port || !ready) return { ok: false, error: 'OSC port not open' };
      const targetLabel = String(payload.target ?? '');
      const target = (config.targets ?? []).find((t) => t.label === targetLabel);
      if (!target)
        return { ok: false, error: `no OSC target configured with label "${targetLabel}"` };
      try {
        port.send(
          { address: String(payload.address ?? '/'), args: (payload.args as unknown[]) ?? [] },
          target.host,
          target.port,
        );
        return { ok: true };
      } catch (err) {
        return { ok: false, error: (err as Error).message };
      }
    },
  };
}

export const oscModule: IntegrationModule = {
  name: 'osc',
  configSchema: {
    type: 'object',
    properties: {
      listenPort: { type: 'number' },
      targets: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            label: { type: 'string' },
            host: { type: 'string' },
            port: { type: 'number' },
          },
        },
      },
    },
  },
  commandTypes: ['osc.send'],
  create,
};
