/**
 * Quote-command builtin action step. Split out of what used to be one 1,200+-line builtin.ts —
 * see this directory's own index.ts for the split rationale.
 */
import type { Platform } from '@streamtool/shared';
import * as repo from '../../repo.js';
import { registerActionStep } from '../registry.js';
import { type BuiltinStepDeps, commandArgs, manifest, sendChatMessage } from './shared.js';

export function registerQuoteSteps(deps: BuiltinStepDeps): void {
  const { db, publisher } = deps;

  registerActionStep(manifest('quote.command'), {
    type: 'quote.command',
    schema: { type: 'object', properties: { platform: { type: 'string' } } },
    async execute(context, params) {
      const args = commandArgs(context.event);
      const reply = (message: string) =>
        sendChatMessage(
          publisher,
          params.platform as Platform | 'all' | undefined,
          context.event.platform,
          message,
        );

      const sub = args[0]?.toLowerCase();
      if (sub === 'add') {
        const text = args.slice(1).join(' ').trim();
        if (!text) {
          await reply('Usage: !quote add <text>');
          return { ok: true };
        }
        const quote = await repo.addQuote(db, text, context.event.source.username || null);
        await reply(`Added quote #${quote.id}.`);
        return { ok: true, output: quote };
      }
      if (sub === 'del' || sub === 'delete' || sub === 'remove') {
        const id = Number(args[1]);
        if (!Number.isInteger(id)) {
          await reply('Usage: !quote del <number>');
          return { ok: true };
        }
        const deleted = await repo.deleteQuote(db, id);
        await reply(deleted ? `Deleted quote #${id}.` : `No quote #${id}.`);
        return { ok: true };
      }

      const requestedId = sub !== undefined && /^\d+$/.test(sub) ? Number(sub) : undefined;
      const quote =
        requestedId !== undefined
          ? await repo.getQuoteById(db, requestedId)
          : await repo.getRandomQuote(db);

      if (!quote) {
        await reply(
          requestedId !== undefined
            ? `No quote #${requestedId}.`
            : 'No quotes yet — add one with !quote add <text>',
        );
        return { ok: true };
      }
      await reply(`Quote #${quote.id}: ${quote.text}`);
      return { ok: true, output: quote };
    },
  });
}
