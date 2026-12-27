/**
 * Generic game server console over RCON (Source RCON protocol), for games other than Minecraft: any
 * number of servers, addressed by name. Connects when the first command comes and keeps the
 * connection; a dropped one is opened again by the next command.
 */
import { createLogger } from '@streamtool/shared';
import { Rcon } from 'rcon-client';
import type { IntegrationDeps, IntegrationModule, RunningIntegration } from '../types.js';

const log = createLogger('integrations');

interface RconServer {
  name: string;
  host: string;
  port: number;
  password: string;
}

function create(deps: IntegrationDeps): RunningIntegration {
  const config = deps.config as { servers?: RconServer[] };
  const clients = new Map<string, Promise<Rcon>>();
  let running = false;
  let connected = false;
  let error: string | null = null;

  function connect(server: RconServer): Promise<Rcon> {
    const known = clients.get(server.name);
    if (known) return known;
    const { host, port, password } = server;
    const client = Rcon.connect({ host, port: Number(port), password }).then(
      (rcon) => {
        connected = true;
        error = null;
        rcon.on('end', () => {
          if (clients.get(server.name) === client) clients.delete(server.name);
          connected = clients.size > 0;
        });
        rcon.on('error', (err: Error) =>
          log.error('rcon socket error', { server: server.name, error: err.message }),
        );
        return rcon;
      },
      (err: Error) => {
        clients.delete(server.name);
        connected = clients.size > 0;
        error = `${server.name}: ${err.message}`;
        throw err;
      },
    );
    clients.set(server.name, client);
    return client;
  }

  return {
    name: 'rcon',
    async enable() {
      running = true;
    },
    async disable() {
      running = false;
      const open = [...clients.values()];
      clients.clear();
      connected = false;
      await Promise.all(open.map((c) => c.then((rcon) => rcon.end()).catch(() => {})));
    },
    isConnected: () => connected,
    lastError: () => error,
    async handleCommand(_type, payload) {
      const command = String(payload.command ?? '').trim();
      if (!command) return { ok: false, error: 'no command given' };
      if (!running) return { ok: false, error: 'the RCON integration is switched off' };
      const servers = Array.isArray(config.servers) ? config.servers : [];
      const server = payload.server
        ? servers.find((s) => s.name === payload.server)
        : servers.length === 1
          ? servers[0]
          : undefined;
      if (!server) return { ok: false, error: `no server named "${payload.server ?? ''}"` };
      try {
        return { ok: true, output: await (await connect(server)).send(command) };
      } catch (err) {
        return { ok: false, error: (err as Error).message };
      }
    },
  };
}

export const rconModule: IntegrationModule = {
  name: 'rcon',
  configSchema: {
    type: 'object',
    properties: {
      servers: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            name: { type: 'string' },
            host: { type: 'string' },
            port: { type: 'number' },
            password: { type: 'string' },
          },
        },
      },
    },
  },
  commandTypes: ['rcon.command'],
  secretFields: ['servers[].password'],
  create,
};
