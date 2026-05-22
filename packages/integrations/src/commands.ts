/**
 * Consumes OutboundCommands core dispatches with target: 'integrations' (see
 * packages/core/src/plugins/dispatch.ts). Routes each by command.type to
 * whichever loaded integration declared that type in its commandTypes —
 * generic over the integration list, same shape as packages/twitch/src/commands.ts.
 */
import { COMMANDS_CHANNEL, type OutboundCommand } from '@streamtool/shared';
import type { Redis } from 'ioredis';
import type { LoadedIntegration } from './registry.js';

export function subscribeToCommands(subscriber: Redis, integrations: LoadedIntegration[]): void {
  const byCommandType = new Map<string, LoadedIntegration>();
  for (const integration of integrations) {
    for (const type of integration.commandTypes) {
      byCommandType.set(type, integration);
    }
  }

  subscriber.subscribe(COMMANDS_CHANNEL, (err) => {
    if (err) console.error('[integrations] failed to subscribe to commands channel:', err);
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

    const owner = byCommandType.get(command.type);
    if (!owner?.instance.handleCommand) {
      console.warn(`[integrations] no handler registered for command type "${command.type}"`);
      return;
    }
    owner.instance
      .handleCommand(command.type, command.payload)
      .then((result) => {
        if (!result.ok) {
          console.error(
            `[integrations] ${owner.name} command ${command.type} failed:`,
            result.error,
          );
        }
      })
      .catch((err) =>
        console.error(`[integrations] ${owner.name} command ${command.type} threw:`, err),
      );
  });
}
