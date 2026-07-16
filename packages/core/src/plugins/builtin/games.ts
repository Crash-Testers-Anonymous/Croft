/**
 * Fun chat-game builtin action steps: 8ball, roulette, raid. Split out of what used to be one
 * 1,200+-line builtin.ts — see this directory's own index.ts for the split rationale.
 */
import type { Platform } from '@streamtool/shared';
import * as repo from '../../repo.js';
import { registerActionStep } from '../registry.js';
import { type BuiltinStepDeps, commandArgs, manifest, sendChatMessage } from './shared.js';

const EIGHT_BALL_RESPONSES = [
  'It is certain.',
  'Without a doubt.',
  'Yes, definitely.',
  'You may rely on it.',
  'As I see it, yes.',
  'Most likely.',
  'Outlook good.',
  'Signs point to yes.',
  'Reply hazy, try again.',
  'Ask again later.',
  'Better not tell you now.',
  'Cannot predict now.',
  'Concentrate and ask again.',
  "Don't count on it.",
  'My reply is no.',
  'My sources say no.',
  'Outlook not so good.',
  'Very doubtful.',
];

export function registerGameSteps(deps: BuiltinStepDeps): void {
  const { db, publisher } = deps;

  registerActionStep(manifest('game.8ball'), {
    type: 'game.8ball',
    schema: { type: 'object', properties: { platform: { type: 'string' } } },
    async execute(context, params) {
      const response =
        EIGHT_BALL_RESPONSES[Math.floor(Math.random() * EIGHT_BALL_RESPONSES.length)];
      await sendChatMessage(
        publisher,
        params.platform as Platform | 'all' | undefined,
        context.event.platform,
        `🎱 ${response}`,
      );
      return { ok: true, output: { response } };
    },
  });

  // 50/50 double-or-nothing — no house edge by design, this is a fun/self-contained MVP, not a
  // gambling-economy feature (no configurable odds/limits — that'd need product input on what
  // "fair" means here, so it's left at the simplest defensible default).
  registerActionStep(manifest('game.roulette'), {
    type: 'game.roulette',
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
      const amount = Number(args[0]);
      if (!Number.isInteger(amount) || amount <= 0) {
        await reply('Usage: !roulette <amount>');
        return { ok: true };
      }
      const label = await repo.getCurrencyLabel(db);
      const balance = await repo.getLoyaltyBalance(
        db,
        context.event.platform,
        context.event.source.userId,
      );
      if (balance < amount) {
        await reply(`You only have ${balance} ${label}.`);
        return { ok: true };
      }
      const won = Math.random() < 0.5;
      const newBalance = await repo.adjustLoyaltyBalance(
        db,
        context.event.platform,
        context.event.source.userId,
        context.event.source.username,
        won ? amount : -amount,
        'roulette',
      );
      await reply(
        won
          ? `🎰 ${context.event.source.username} won ${amount} ${label}! Balance: ${newBalance}.`
          : `🎰 ${context.event.source.username} lost ${amount} ${label}. Balance: ${newBalance}.`,
      );
      return { ok: true, output: { won, balance: newBalance } };
    },
  });

  // Chat-initiated hype message — deliberately distinct from the platform's real raid event
  // (see @streamtool/shared's EventType 'raid', already handled by alert-box etc.); this is a
  // "!raid <channel>" fun/community command with no platform API call behind it.
  registerActionStep(manifest('game.raid'), {
    type: 'game.raid',
    schema: { type: 'object', properties: { platform: { type: 'string' } } },
    async execute(context, params) {
      const args = commandArgs(context.event);
      const target = (args[0] ?? '').replace(/^@/, '');
      const message = target
        ? `🚨 ${context.event.source.username} is leading a raid on ${target}! Let's go! 🚨`
        : `🚨 ${context.event.source.username} is starting a raid! 🚨`;
      await sendChatMessage(
        publisher,
        params.platform as Platform | 'all' | undefined,
        context.event.platform,
        message,
      );
      return { ok: true };
    },
  });
}
