/**
 * Raffle and poll builtin action steps. Chat commands drive entry/vote; the dashboard drives
 * create/close/cancel. Overlay state is pushed via the standard overlay.trigger command path.
 */
import { recordRaffleWinners, type StreamEventSource, type UserLevel } from '@streamtool/shared';
import { publishCommand } from '../../redis.js';
import * as repo from '../../repo.js';
import { registerActionStep } from '../registry.js';
import { type BuiltinStepDeps, commandArgs, manifest, sendChatMessage } from './shared.js';

const RAFFLE_OVERLAY = 'raffle';
const POLL_OVERLAY = 'poll';

function isSubOrMember(userLevel?: string): boolean {
  return userLevel === 'subscriber' || userLevel === 'broadcaster';
}

function entryWeight(subMultiplier: number, userLevel?: string): number {
  return isSubOrMember(userLevel) ? subMultiplier : 1;
}

export function registerRafflePollSteps(deps: BuiltinStepDeps): void {
  const { db, publisher } = deps;

  async function notifyRaffleOverlay(type: string, data: Record<string, unknown>): Promise<void> {
    await publishCommand(publisher, {
      target: 'overlays',
      type: 'overlay.trigger',
      payload: { overlay: RAFFLE_OVERLAY, type, data },
    });
  }

  async function notifyPollOverlay(type: string, data: Record<string, unknown>): Promise<void> {
    await publishCommand(publisher, {
      target: 'overlays',
      type: 'overlay.trigger',
      payload: { overlay: POLL_OVERLAY, type, data },
    });
  }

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
      const settings = await repo.getRafflePollSettings(db);
      const aliases = settings.raffleEnterAliases;
      const name = String(params.name ?? 'Raffle');
      const winnerCount = Math.max(1, Math.floor(Number(params.winnerCount ?? 1)));
      const subMultiplier = Math.max(1, Number(params.subMultiplier ?? 1));
      const entryCostRaw = params.entryCost;
      const entryCost =
        entryCostRaw === undefined ? null : Math.max(0, Math.floor(Number(entryCostRaw)));
      const durationSecondsRaw = params.durationSeconds;
      const durationSeconds =
        durationSecondsRaw === undefined
          ? null
          : Math.max(0, Math.floor(Number(durationSecondsRaw))) || null;

      const endsAt = durationSeconds ? new Date(Date.now() + durationSeconds * 1000) : null;
      const raffle = await repo.createRaffle(db, {
        name,
        winnerCount,
        subMultiplier,
        entryCost,
        durationSeconds,
        endsAt,
        winnerMessage: String(params.winnerMessage ?? ''),
      });
      if (!raffle) {
        await sendChatMessage(publisher, undefined, context.event, 'A raffle is already open.');
        return { ok: true };
      }
      await notifyRaffleOverlay('raffle.open', {
        id: raffle.id,
        name: raffle.name,
        winnerCount: raffle.winnerCount,
        entryCost: raffle.entryCost,
        endsAt: raffle.endsAt?.toISOString() ?? null,
        aliases,
        entries: 0,
      });
      await sendChatMessage(
        publisher,
        undefined,
        context.event,
        `🎟️ Raffle "${raffle.name}" is open! Type !${aliases[0]} to enter.${
          entryCost ? ` Cost: ${entryCost} points.` : ''
        }`,
      );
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
      const raffle = await repo.getOpenRaffle(db);
      if (!raffle) {
        await sendChatMessage(publisher, undefined, context.event, 'No raffle is currently open.');
        return { ok: true };
      }
      const entries = await repo.getRaffleEntries(db, raffle.id);
      let winners: Awaited<ReturnType<typeof repo.getRaffleEntries>> = [];
      if (entries.length > 0) {
        winners = repo.drawWeightedWinners(entries, raffle.winnerCount);
      }
      const closed = await repo.closeRaffle(db, raffle.id);
      if (!closed) return { ok: true };
      recordRaffleWinners(closed.name, winners.length);

      const names = winners.map((w) => w.displayName ?? w.username).join(', ');
      const message = closed.winnerMessage?.replace(/\{winners\}/g, names) ?? '';
      await notifyRaffleOverlay('raffle.winner', {
        id: closed.id,
        name: closed.name,
        winners: winners.map((w) => ({
          username: w.username,
          displayName: w.displayName,
          platform: w.platform,
        })),
      });
      await notifyRaffleOverlay('raffle.close', {
        id: closed.id,
        name: closed.name,
        entryCount: entries.length,
      });
      await sendChatMessage(
        publisher,
        undefined,
        context.event,
        `🎉 Raffle "${closed.name}" winner${winners.length === 1 ? '' : 's'}: ${names || 'no one'}. ${message}`,
      );
      return { ok: true, output: { winners } };
    },
  });

  // --- Raffle cancel ---
  registerActionStep(manifest('raffle.cancel'), {
    type: 'raffle.cancel',
    schema: { type: 'object', properties: {} },
    async execute(context) {
      const raffle = await repo.getOpenRaffle(db);
      if (!raffle) {
        await sendChatMessage(publisher, undefined, context.event, 'No raffle is currently open.');
        return { ok: true };
      }
      await repo.cancelRaffle(db, raffle.id);
      await notifyRaffleOverlay('raffle.cancel', {
        id: raffle.id,
        name: raffle.name,
      });
      await sendChatMessage(
        publisher,
        undefined,
        context.event,
        `Raffle "${raffle.name}" cancelled.`,
      );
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
      const settings = await repo.getRafflePollSettings(db);
      const aliases = settings.pollVoteAliases;
      const question = String(params.question ?? 'Poll');
      const rawOptions = Array.isArray(params.options) ? params.options : [];
      const options = rawOptions.map(String).filter(Boolean);
      const subMultiplier = Math.max(1, Number(params.subMultiplier ?? 1));
      const durationSecondsRaw = params.durationSeconds;
      const durationSeconds =
        durationSecondsRaw === undefined
          ? null
          : Math.max(0, Math.floor(Number(durationSecondsRaw))) || null;

      if (options.length < 2) {
        await sendChatMessage(
          publisher,
          undefined,
          context.event,
          'A poll needs at least 2 options.',
        );
        return { ok: true };
      }
      const endsAt = durationSeconds ? new Date(Date.now() + durationSeconds * 1000) : null;
      const poll = await repo.createPoll(db, {
        question,
        options,
        subMultiplier,
        durationSeconds,
        endsAt,
        allowMultiple: false,
      });
      if (!poll) {
        await sendChatMessage(publisher, undefined, context.event, 'A poll is already open.');
        return { ok: true };
      }
      await notifyPollOverlay('poll.open', {
        id: poll.id,
        question: poll.question,
        options: poll.options,
        endsAt: poll.endsAt?.toISOString() ?? null,
        aliases,
        votes: options.map(() => 0),
      });
      const optsText = poll.options.map((o, i) => `${i + 1}. ${o}`).join(' ');
      await sendChatMessage(
        publisher,
        undefined,
        context.event,
        `📊 ${poll.question} ${optsText} — type !${aliases[0]} <number> to vote.`,
      );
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
      const poll = await repo.getOpenPoll(db);
      if (!poll) {
        await sendChatMessage(publisher, undefined, context.event, 'No poll is currently open.');
        return { ok: true };
      }
      const votes = await repo.getPollVotes(db, poll.id);
      const totals = repo.computePollResults(poll, votes);
      const max = totals.reduce((m, v) => Math.max(m, v), 0);
      const winnerIndexes = totals
        .map((v, i) => (v === max && max > 0 ? i : -1))
        .filter((i) => i >= 0);
      const closed = await repo.closePoll(db, poll.id);
      if (!closed) return { ok: true };

      await notifyPollOverlay('poll.close', {
        id: closed.id,
        question: closed.question,
        options: closed.options,
        votes: totals,
        winnerIndexes,
      });
      const resultText = winnerIndexes.length
        ? `Winner${winnerIndexes.length > 1 ? 's (tie)' : ''}: ${winnerIndexes.map((i) => closed.options[i]).join(', ')}`
        : 'No votes.';
      await sendChatMessage(publisher, undefined, context.event, `📊 Poll closed. ${resultText}`);
      return { ok: true };
    },
  });

  // --- Poll cancel ---
  registerActionStep(manifest('poll.cancel'), {
    type: 'poll.cancel',
    schema: { type: 'object', properties: {} },
    async execute(context) {
      const poll = await repo.getOpenPoll(db);
      if (!poll) {
        await sendChatMessage(publisher, undefined, context.event, 'No poll is currently open.');
        return { ok: true };
      }
      await repo.cancelPoll(db, poll.id);
      await notifyPollOverlay('poll.cancel', {
        id: poll.id,
        question: poll.question,
      });
      await sendChatMessage(
        publisher,
        undefined,
        context.event,
        `Poll "${poll.question}" cancelled.`,
      );
      return { ok: true };
    },
  });
}

// unused import guard — we don't need StreamEventSource directly, but keeping it typed for future
export type { StreamEventSource };
