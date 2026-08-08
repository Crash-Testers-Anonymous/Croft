/**
 * OSC integration (bidirectional UDP). One UDP port listens for inbound OSC
 * messages (→ osc.message events); outbound osc.send messages go to any of
 * several configured named targets (host, port, label).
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

interface OscTarget {
  label: string;
  host: string;
  port: number;
}

interface OscConfig {
  listenPort?: number;
  /** Defaults to loopback — 0.0.0.0 would accept unauthenticated OSC (spoofable UDP, no auth) from anyone on the network, which can inject StreamEvents that fire triggers. Set explicitly to widen it. */
  listenAddress?: string;
  targets?: OscTarget[];
}

const OPEN_TIMEOUT_MS = 5000;

function create(deps: IntegrationDeps): RunningIntegration {
  const config = deps.config as OscConfig;
  let port: InstanceType<typeof osc.UDPPort> | null = null;
  let ready = false;

  return {
    name: 'osc',
    async enable() {
      if (!config.listenPort) return;
      const localAddress = config.listenAddress ?? '127.0.0.1';
      const candidate = new osc.UDPPort({ localAddress, localPort: config.listenPort });
      candidate.on('message', (message: { address: string; args: unknown[] }) => {
        deps
          .publish({
            platform: 'osc',
            type: 'osc.message',
            source: { userId: 'osc', username: 'osc', displayName: 'OSC' },
            data: { address: message.address, args: message.args },
          })
          .catch((err) => log.error('failed to publish osc.message event', { error: err }));
      });
      candidate.on('error', (err: Error) => log.error('osc port error', { error: err.message }));

      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
          reject(
            new Error(`OSC port ${config.listenPort} did not open within ${OPEN_TIMEOUT_MS}ms`),
          );
        }, OPEN_TIMEOUT_MS);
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
      listenAddress: { type: 'string' },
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
