/**
 * Carries out game effect operations on games with a server console (docs/features/game-effects.md): the
 * Minecraft integration or one of the servers of the generic RCON integration. core has already
 * built and checked every command; this only sends them and compares the replies.
 */
import {
  ANY_REPLY,
  COMMANDS_CHANNEL,
  createLogger,
  GAME_OP_COMMAND,
  type GameOp,
  type GameOpResult,
  type OutboundCommand,
  runGameOp,
} from '@streamtool/shared';
import type { Redis } from 'ioredis';
import type { LoadedIntegration } from './registry.js';

const log = createLogger('integrations');
const MAX_REPLY = 2000;

/** How servers say no. Only used for effects without an expected reply of their own. */
const ERROR_REPLY =
  /^\s*(unknown|incorrect|invalid|error|failed|no (player|entity|such|items)|can(no|')t|could ?n[o']t|expected|syntax|usage:|not found|permission denied|you (are|do) not)|unknown command|command not found|not recognized|cannot execute|<--\[HERE\]/i;

function isConfirmed(reply: string, ok: string): boolean {
  return new RegExp(ok).test(reply) && !(ok === ANY_REPLY && ERROR_REPLY.test(reply));
}

type Send = (command: string) => Promise<string>;

/** Runs the operation's commands in order and stops at the first one without the expected reply. */
export async function runConsoleOp(op: GameOp, send: Send): Promise<Omit<GameOpResult, 'opId'>> {
  if (op.captures) {
    const values: Array<Record<string, string>> = [];
    for (const { run, or, pattern } of op.captures) {
      const read = async (command: string) => (await send(command)).slice(0, MAX_REPLY);
      let reply = await read(run);
      let groups = new RegExp(pattern).exec(reply)?.groups;
      if (!groups && or) {
        reply = await read(or);
        groups = new RegExp(pattern).exec(reply)?.groups;
      }
      if (!groups) return { ok: false, touched: false, error: explain(reply) };
      values.push({ ...groups });
    }
    return { ok: true, values };
  }
  const confirmed: string[] = [];
  let failed: string | null = null;
  for (const { run, ok } of op.commands ?? []) {
    let reply: string;
    try {
      reply = (await send(run)).slice(0, MAX_REPLY);
    } catch (err) {
      // The connection broke: this command may have arrived.
      return { ok: false, touched: true, confirmed, error: (err as Error).message };
    }
    if (isConfirmed(reply, ok)) {
      confirmed.push(run);
      continue;
    }
    failed ??= explain(reply);
    // Undoing is best effort for every command; starting stops at the first problem.
    if (op.phase !== 'undo') break;
  }
  const touched = confirmed.length > 0;
  return failed === null ? { ok: true } : { ok: false, touched, confirmed, error: failed };
}

function explain(reply: string): string {
  const line = reply.split('\n')[0].trim().slice(0, 120);
  return line ? `the game said: ${line}` : 'the game did not do it, is the player online?';
}

export function serveGameConsoles(
  subscriber: Redis,
  publisher: Redis,
  integrations: LoadedIntegration[],
): void {
  subscriber.on('message', (channel, message) => {
    if (channel !== COMMANDS_CHANNEL) return;
    let command: OutboundCommand;
    try {
      command = JSON.parse(message);
    } catch {
      return;
    }
    if (command?.target !== 'integrations' || command.type !== GAME_OP_COMMAND) return;
    const op = command.payload as unknown as GameOp;
    const name = op.connector === 'minecraft' ? 'minecraft' : 'rcon';
    const instance = integrations.find((i) => i.name === name && i.enabled)?.instance;
    runGameOp(publisher, op.opId, 'integrations', async () => {
      if (!instance?.handleCommand) {
        return { ok: false, touched: false, error: `the ${name} integration is switched off` };
      }
      let reached = false;
      const result = await runConsoleOp(op, async (run) => {
        const sent = await instance.handleCommand?.(`${name}.command`, {
          command: run,
          server: op.ref,
        });
        if (!sent?.ok) throw new Error(sent?.error ?? 'no answer');
        reached = true;
        return String(sent.output ?? '');
      });
      // Never connected at all: nothing can have happened, so nothing has to be undone.
      return !reached && !instance.isConnected() ? { ...result, touched: false } : result;
    }).catch((err) => log.error('game operation failed', { opId: op.opId, error: err }));
  });
}
