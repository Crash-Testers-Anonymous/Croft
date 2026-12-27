/**
 * Consumes OutboundCommands core dispatches with target: 'kick' (see packages/core/src/plugins/
 * dispatch.ts). Scoped down relative to twitch/commands.ts's much larger switch — Kick's public
 * API (per api.ts's own doc comment) only documents a handful of write endpoints, so only the
 * command types Kick's API can actually satisfy are handled here; everything else silently falls
 * through, same as twitch/commands.ts's own `default` case.
 */

import type { Database } from '@streamtool/db';
import { COMMANDS_CHANNEL, createLogger, type OutboundCommand } from '@streamtool/shared';
import type { Redis } from 'ioredis';
import * as api from './api.js';
import type { KickAccount } from './auth.js';
import { rememberPost } from './own-posts.js';

const log = createLogger('kick');

export interface CommandDeps {
  db: Database;
  broadcasterUserId: string;
  account: KickAccount;
}

export function subscribeToCommands(subscriber: Redis, deps: CommandDeps): void {
  subscriber.subscribe(COMMANDS_CHANNEL, (err) => {
    if (err) log.error('failed to subscribe to commands channel', { error: err });
  });
  subscriber.on('message', (channel, message) => {
    if (channel !== COMMANDS_CHANNEL) return;
    let command: OutboundCommand;
    try {
      const parsed = JSON.parse(message);
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return;
      command = parsed;
    } catch {
      return;
    }
    if (command.target !== 'kick') return;
    void handleCommand(command, deps).catch((err) =>
      log.error('command failed', { commandType: command.type, error: err }),
    );
  });
}

export async function handleCommand(command: OutboundCommand, deps: CommandDeps): Promise<void> {
  const { payload, type } = command;
  const { db, broadcasterUserId, account } = deps;

  switch (type) {
    case 'chat.send': {
      const message = String(payload.message ?? '');
      rememberPost(account.externalUserId, message); // before sending: the echo can be faster
      await api.sendChatMessage(db, account, broadcasterUserId, message);
      return;
    }
    default:
    // Not ours — dispatch.ts fans a shared set of dispatch step types out to several targets;
    // unmatched types here simply aren't (yet) supported by Kick's public API.
  }
}
