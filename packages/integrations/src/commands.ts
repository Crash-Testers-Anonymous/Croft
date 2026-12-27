/**
 * Consumes OutboundCommands core dispatches with target: 'integrations' (see
 * packages/core/src/plugins/dispatch.ts). Routes each by command.type to
 * whichever loaded integration declared that type in its commandTypes —
 * generic over the integration list, same shape as packages/twitch/src/commands.ts.
 */
import {
  COMMANDS_CHANNEL,
  createLogger,
  GAME_OP_COMMAND,
  type OutboundCommand,
  publishRunReport,
} from '@streamtool/shared';
import type { Redis } from 'ioredis';
import type { LoadedIntegration } from './registry.js';

const log = createLogger('integrations');

export function subscribeToCommands(
  subscriber: Redis,
  integrations: LoadedIntegration[],
  publisher?: Pick<Redis, 'publish'>,
): void {
  const byCommandType = new Map<string, LoadedIntegration>();
  for (const integration of integrations) {
    for (const type of integration.commandTypes) {
      byCommandType.set(type, integration);
    }
  }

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
    if (command.target !== 'integrations') return;
    // A failure also shows in the run history of the action that asked for it.
    const report = (error: string) => {
      if (!publisher) return;
      const part = String(command.payload._part ?? command.type);
      publishRunReport(publisher, command.payload, part, error).catch((err) =>
        log.error('failed to report a command failure', { error: err }),
      );
    };
    if (command.type === GAME_OP_COMMAND) return; // handled by game-console.ts

    const owner = byCommandType.get(command.type);
    if (!owner?.instance.handleCommand) {
      report(`no integration handles "${command.type}"`);
      log.warn(`no handler registered for command type "${command.type}"`, {
        commandType: command.type,
      });
      return;
    }
    owner.instance
      .handleCommand(command.type, command.payload)
      .then((result) => {
        if (!result.ok) {
          report(result.error ?? 'failed');
          log.error(`${owner.name} command ${command.type} failed`, {
            integration: owner.name,
            commandType: command.type,
            error: result.error,
          });
        }
      })
      .catch((err) => {
        report(String((err as Error).message ?? err));
        log.error(`${owner.name} command ${command.type} threw`, {
          integration: owner.name,
          commandType: command.type,
          error: err,
        });
      });
  });
}
