/**
 * Raffle and poll builtin action steps. Chat commands drive entry/vote; the dashboard drives
 * create/close/cancel. Overlay state is pushed via the standard overlay.trigger command path.
 */
import type { StreamEvent, UserLevel } from '@streamtool/shared';
import * as rafflesPolls from '../../raffles-polls.js';
import * as repo from '../../repo.js';
import { registerActionStep } from '../registry.js';
import { type BuiltinStepDeps, commandArgs, manifest, sendChatMessage } from './shared.js';

function isSubOrMember(userLevel?: string): boolean {
  return userLevel === 'subscriber' || userLevel === 'broadcaster';
}

function entryWeight(subMultiplier: number, userLevel?: string): number {
  return isSubOrMember(userLevel) ? subMultiplier : 1;
}

export function registerRafflePollSteps(deps: BuiltinStepDeps): void {
  const { db, publisher } = deps;

  const notifyRaffleOverlay = (type: string, data: Record<string, unknown>) =>
    rafflesPolls.notifyOverlay(deps, 'raffle', type, data);
  const notifyPollOverlay = (type: string, data: Record<string, unknown>) =>
    rafflesPolls.notifyOverlay(deps, 'poll', type, data);
  const sayTo =
    (event: StreamEvent): rafflesPolls.Say =>
    (message) =>
      sendChatMessage(publisher, undefined, event, message);

  // --- Raffle create (command-driven so streamers can trigger from chat) ---
  registerActionStep(manifest('raffle.create'), {
    type: 'raffle.create',
    schema: {
      type: 'object',
      properties: {
        name: { type: 'string' },
        winnerCount: { type: 'number' },
        subMultiplier: { type: 'number' },
        entryCost: { type: 'number' },
        durationSeconds: { type: 'number' },
        winnerMessage: { type: 'string' },
      },
    },
    async execute(context, params) {
      const say = sayTo(context.event);
      const raffle = await rafflesPolls.openRaffle(deps, params, say);
      if (!raffle) {
        await say('A raffle is already open.');
        return { ok: true };
      }
      return { ok: true, output: raffle };
    },
  });

  // --- Raffle entry ---
  registerActionStep(manifest('raffle.enter'), {
    type: 'raffle.enter',
    schema: { type: 'object', properties: {} },
    async execute(context) {
      const raffle = await repo.getOpenRaffle(db);
      if (!raffle) return { ok: true };

      const source = context.event.source;
      const userLevel = (context.event.data as { userLevel?: UserLevel } | undefined)?.userLevel;
      const weight = entryWeight(raffle.subMultiplier, userLevel);

      if (raffle.entryCost && raffle.entryCost > 0) {
        const balance = await repo.getLoyaltyBalance(db, context.event.platform, source.userId);
        if (balance < raffle.entryCost) {
          await sendChatMessage(
            publisher,
            undefined,
            context.event,
            `${source.username}, you need ${raffle.entryCost} points to enter.`,
          );
          return { ok: true };
        }
      }

      // Insert the entry before charging: a viewer who is already entered must not pay again, and
      // an entry that fails for any other reason must not cost points either.
      const result = await repo.addRaffleEntry(db, raffle.id, {
        platform: context.event.platform,
        userId: source.userId,
        username: source.username,
        displayName: source.displayName,
        weight,
      });
      if (!result.ok) {
        if (result.error === 'Already entered.') {
          await sendChatMessage(
            publisher,
            undefined,
            context.event,
            `${source.username}, you're already entered.`,
          );
        }
        return { ok: true };
      }

      if (raffle.entryCost && raffle.entryCost > 0) {
        await repo.adjustLoyaltyBalance(
          db,
          context.event.platform,
          source.userId,
          source.username,
          -raffle.entryCost,
          'raffle-entry',
        );
      }

      const entries = await repo.getRaffleEntries(db, raffle.id);
      await notifyRaffleOverlay('raffle.update', {
        id: raffle.id,
        name: raffle.name,
        entryCount: entries.length,
      });
      await sendChatMessage(
        publisher,
        undefined,
        context.event,
        `${source.username}, you're entered! ${entries.length} total entrants.`,
      );
      return { ok: true };
    },
  });

  // --- Raffle close + draw ---
  registerActionStep(manifest('raffle.close'), {
    type: 'raffle.close',
    schema: { type: 'object', properties: {} },
    async execute(context) {
      const say = sayTo(context.event);
      const raffle = await repo.getOpenRaffle(db);
      if (!raffle) {
        await say('No raffle is currently open.');
        return { ok: true };
      }
      const closed = await rafflesPolls.closeRaffle(deps, raffle, say);
      return closed ? { ok: true, output: { winners: closed.winners } } : { ok: true };
    },
  });

  // --- Raffle cancel ---
  registerActionStep(manifest('raffle.cancel'), {
    type: 'raffle.cancel',
    schema: { type: 'object', properties: {} },
    async execute(context) {
      const say = sayTo(context.event);
      const raffle = await repo.getOpenRaffle(db);
      if (raffle) await rafflesPolls.cancelRaffle(deps, raffle, say);
      else await say('No raffle is currently open.');
      return { ok: true };
    },
  });

  // --- Poll create ---
  registerActionStep(manifest('poll.create'), {
    type: 'poll.create',
    schema: {
      type: 'object',
      properties: {
        question: { type: 'string' },
        options: { type: 'array', items: { type: 'string' } },
        subMultiplier: { type: 'number' },
        durationSeconds: { type: 'number' },
      },
    },
    async execute(context, params) {
      const say = sayTo(context.event);
      const options = (Array.isArray(params.options) ? params.options : [])
        .map(String)
        .filter(Boolean);
      if (options.length < 2) {
        await say('A poll needs at least 2 options.');
        return { ok: true };
      }
      const poll = await rafflesPolls.openPoll(deps, { ...params, options }, say);
      if (!poll) {
        await say('A poll is already open.');
        return { ok: true };
      }
      return { ok: true, output: poll };
    },
  });

  // --- Poll vote ---
  registerActionStep(manifest('poll.vote'), {
    type: 'poll.vote',
    schema: { type: 'object', properties: {} },
    async execute(context) {
      const poll = await repo.getOpenPoll(db);
      if (!poll) return { ok: true };

      const args = commandArgs(context.event);
      const raw = args[0];
      const optionIndex = raw === undefined ? NaN : Number(raw) - 1;
      if (!Number.isInteger(optionIndex) || optionIndex < 0 || optionIndex >= poll.options.length) {
        await sendChatMessage(
          publisher,
          undefined,
          context.event,
          `${context.event.source.username}, vote with a number between 1 and ${poll.options.length}.`,
        );
        return { ok: true };
      }

      const source = context.event.source;
      const userLevel = (context.event.data as { userLevel?: UserLevel } | undefined)?.userLevel;
      const weight = entryWeight(poll.subMultiplier, userLevel);
      const result = await repo.addPollVote(db, poll.id, {
        platform: context.event.platform,
        userId: source.userId,
        username: source.username,
        displayName: source.displayName,
        optionIndex,
        weight,
      });
      if (!result.ok) {
        if (result.error === 'Already voted.') {
          await sendChatMessage(
            publisher,
            undefined,
            context.event,
            `${source.username}, you already voted.`,
          );
        }
        return { ok: true };
      }

      const votes = await repo.getPollVotes(db, poll.id);
      const totals = repo.computePollResults(poll, votes);
      await notifyPollOverlay('poll.update', {
        id: poll.id,
        question: poll.question,
        options: poll.options,
        votes: totals,
      });
      return { ok: true };
    },
  });

  // --- Poll close ---
  registerActionStep(manifest('poll.close'), {
    type: 'poll.close',
    schema: { type: 'object', properties: {} },
    async execute(context) {
      const say = sayTo(context.event);
      const poll = await repo.getOpenPoll(db);
      if (poll) await rafflesPolls.closePoll(deps, poll, say);
      else await say('No poll is currently open.');
      return { ok: true };
    },
  });

  // --- Poll cancel ---
  registerActionStep(manifest('poll.cancel'), {
    type: 'poll.cancel',
    schema: { type: 'object', properties: {} },
    async execute(context) {
      const say = sayTo(context.event);
      const poll = await repo.getOpenPoll(db);
      if (poll) await rafflesPolls.cancelPoll(deps, poll, say);
      else await say('No poll is currently open.');
      return { ok: true };
    },
  });
}
