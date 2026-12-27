/**
 * Loyalty points builtin action steps: balance, give, add/subtract, redeem, leaderboard. Split
 * out of what used to be one 1,200+-line builtin.ts — see this directory's own index.ts for the
 * split rationale.
 */
import type { Platform } from '@streamtool/shared';
import * as repo from '../../repo.js';
import { registerActionStep } from '../registry.js';
import { type BuiltinStepDeps, commandArgs, manifest, sendChatMessage } from './shared.js';

/** Lets the linked action (temporary VIP) give the points back if it cannot deliver. */
function notePayment(event: { data: unknown }, cost: number): void {
  if (event.data && typeof event.data === 'object') {
    (event.data as { redeemed?: { cost: number } }).redeemed = { cost };
  }
}

export function registerLoyaltySteps(deps: BuiltinStepDeps): void {
  const { db, publisher } = deps;

  registerActionStep(manifest('points.add'), {
    type: 'points.add',
    schema: { type: 'object', properties: { amount: { type: 'number' } } },
    async execute(context, params) {
      const balance = await repo.adjustLoyaltyBalance(
        db,
        context.event.platform,
        context.event.source.userId,
        context.event.source.username,
        Number(params.amount ?? 0),
      );
      return { ok: true, output: { balance } };
    },
  });

  registerActionStep(manifest('points.subtract'), {
    type: 'points.subtract',
    schema: { type: 'object', properties: { amount: { type: 'number' } } },
    async execute(context, params) {
      const balance = await repo.adjustLoyaltyBalance(
        db,
        context.event.platform,
        context.event.source.userId,
        context.event.source.username,
        -Number(params.amount ?? 0),
      );
      return { ok: true, output: { balance } };
    },
  });

  registerActionStep(manifest('points.redeem'), {
    type: 'points.redeem',
    schema: { type: 'object', properties: { itemId: { type: 'number' } } },
    async execute(context, params) {
      const result = await repo.redeemStoreItem(
        db,
        Number(params.itemId),
        context.event.platform,
        context.event.source.userId,
        context.event.source.username,
      );
      if (
        result.ok &&
        result.item?.fulfillmentType === 'action_trigger' &&
        result.item.linkedActionId
      ) {
        notePayment(context.event, result.item.cost);
        context.log(
          `points.redeem: item ${result.item.id} fired linked action ${result.item.linkedActionId}`,
        );
        // Linked-action execution is wired up by the executor, which owns running whole actions;
        // this step only records the redemption and reports which action should fire next.
        return { ok: true, output: { linkedActionId: result.item.linkedActionId } };
      }
      return result.ok ? { ok: true } : { ok: false, error: result.error };
    },
  });

  // Chat-typed counterpart to points.redeem — that step takes a numeric itemId (set by whoever
  // built the action, e.g. a channel-points redemption trigger); this one resolves a viewer-typed
  // item NAME instead, since a chat command has no id to reference. Same underlying
  // repo.redeemStoreItem, same linked-action chaining (see executor.ts's runAction).
  registerActionStep(manifest('redeem.command'), {
    type: 'redeem.command',
    schema: { type: 'object', properties: { platform: { type: 'string' } } },
    async execute(context, params) {
      const args = commandArgs(context.event);
      const reply = (message: string) =>
        sendChatMessage(
          publisher,
          params.platform as Platform | 'all' | undefined,
          context.event,
          message,
        );

      if (args.length === 0) {
        const items = await repo.listStoreItems(db);
        await reply(
          items.length === 0
            ? 'No redeemable items right now.'
            : `Redeemable: ${items.map((i) => `${i.name} (${i.cost})`).join(', ')}`,
        );
        return { ok: true };
      }

      const itemName = args.join(' ');
      const item = await repo.findStoreItemByName(db, itemName);
      if (!item) {
        await reply(`No item named "${itemName}". Type !redeem to see what's available.`);
        return { ok: true };
      }

      const result = await repo.redeemStoreItem(
        db,
        item.id,
        context.event.platform,
        context.event.source.userId,
        context.event.source.username,
      );
      if (!result.ok) {
        await reply(result.error ?? 'Redemption failed.');
        return { ok: true };
      }
      notePayment(context.event, item.cost);
      await reply(`${context.event.source.username} redeemed ${item.name}!`);

      if (result.item?.fulfillmentType === 'action_trigger' && result.item.linkedActionId) {
        context.log(
          `redeem.command: item ${result.item.id} fired linked action ${result.item.linkedActionId}`,
        );
        return { ok: true, output: { linkedActionId: result.item.linkedActionId } };
      }
      return { ok: true };
    },
  });

  registerActionStep(manifest('points.balance'), {
    type: 'points.balance',
    schema: { type: 'object', properties: { platform: { type: 'string' } } },
    async execute(context, params) {
      const balance = await repo.getLoyaltyBalance(
        db,
        context.event.platform,
        context.event.source.userId,
      );
      const label = await repo.getCurrencyLabel(db);
      await sendChatMessage(
        publisher,
        params.platform as Platform | 'all' | undefined,
        context.event,
        `${context.event.source.displayName || context.event.source.username}: ${balance} ${label}`,
      );
      return { ok: true, output: { balance } };
    },
  });

  registerActionStep(manifest('points.give'), {
    type: 'points.give',
    schema: { type: 'object', properties: { platform: { type: 'string' } } },
    async execute(context, params) {
      const args = commandArgs(context.event);
      const reply = (message: string) =>
        sendChatMessage(
          publisher,
          params.platform as Platform | 'all' | undefined,
          context.event,
          message,
        );
      const targetUsername = (args[0] ?? '').replace(/^@/, '');
      const amount = Number(args[1]);
      if (!targetUsername || !Number.isInteger(amount) || amount <= 0) {
        await reply('Usage: !give <user> <amount>');
        return { ok: true };
      }
      const label = await repo.getCurrencyLabel(db);
      if (targetUsername.toLowerCase() === context.event.source.username.toLowerCase()) {
        await reply(`You can't give ${label} to yourself.`);
        return { ok: true };
      }
      const recipient = await repo.findLoyaltyAccountByUsername(
        db,
        context.event.platform,
        targetUsername,
      );
      if (!recipient) {
        await reply(`${targetUsername} hasn't earned any ${label} yet.`);
        return { ok: true };
      }
      const result = await repo.transferLoyaltyPoints(
        db,
        context.event.platform,
        { userId: context.event.source.userId, username: context.event.source.username },
        { userId: recipient.userId, username: recipient.username },
        amount,
      );
      if (!result) {
        await reply(`You don't have ${amount} ${label} to give.`);
        return { ok: true };
      }
      await reply(`Gave ${amount} ${label} to ${recipient.username}.`);
      return { ok: true, output: result };
    },
  });

  registerActionStep(manifest('points.leaderboard'), {
    type: 'points.leaderboard',
    schema: {
      type: 'object',
      properties: { platform: { type: 'string' }, limit: { type: 'number' } },
    },
    async execute(context, params) {
      const limit = Math.min(Math.max(1, Number(params.limit ?? 5)), 10);
      const rows = await repo.getLeaderboard(db, limit);
      const label = await repo.getCurrencyLabel(db);
      const message =
        rows.length === 0
          ? `No ${label} tracked yet.`
          : `Top ${label}: ${rows.map((r, i) => `${i + 1}. ${r.username} (${r.balance})`).join(', ')}`;
      await sendChatMessage(
        publisher,
        params.platform as Platform | 'all' | undefined,
        context.event,
        message,
      );
      return { ok: true, output: { rows } };
    },
  });
}
