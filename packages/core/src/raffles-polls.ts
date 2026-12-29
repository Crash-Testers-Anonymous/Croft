/**
 * Opening and closing raffles and polls, for everything that can do it: the action steps (chat),
 * the dashboard's routes, and the clock when one was opened for a limited time. Each tells the
 * overlay and the chat; `say` is where that chat message goes.
 */
import type { Database } from '@streamtool/db';
import { createLogger, recordRaffleWinners, type StreamEvent } from '@streamtool/shared';
import type { Redis } from 'ioredis';
import { sendChatMessage } from './plugins/builtin/shared.js';
import { publishCommand } from './redis.js';
import * as repo from './repo.js';

const log = createLogger('core');

export interface Deps {
  db: Database;
  publisher: Redis;
}
export type Say = (message: string) => Promise<void>;
type Raffle = NonNullable<Awaited<ReturnType<typeof repo.getOpenRaffle>>>;
type Poll = NonNullable<Awaited<ReturnType<typeof repo.getOpenPoll>>>;

/** The chat of every platform, for what nobody typed: the dashboard and the clock. */
export const sayEverywhere =
  ({ publisher }: Deps): Say =>
  (message) =>
    sendChatMessage(publisher, 'all', { data: {} } as StreamEvent, message);

export const notifyOverlay = (
  { publisher }: Deps,
  overlay: 'raffle' | 'poll',
  type: string,
  data: Record<string, unknown>,
) =>
  publishCommand(publisher, {
    target: 'overlays',
    type: 'overlay.trigger',
    payload: { overlay, type, data },
  });

/** Seconds as given by a form, a step or the API; nothing or 0 = until somebody closes it. */
function limit(durationSeconds: unknown) {
  const seconds = Math.max(0, Math.floor(Number(durationSeconds ?? 0))) || null;
  return {
    durationSeconds: seconds,
    endsAt: seconds ? new Date(Date.now() + seconds * 1000) : null,
  };
}

/** null when one is open already. */
export async function openRaffle(
  deps: Deps,
  input: {
    name?: unknown;
    winnerCount?: unknown;
    subMultiplier?: unknown;
    entryCost?: unknown;
    durationSeconds?: unknown;
    winnerMessage?: unknown;
  },
  say: Say,
): Promise<Raffle | null> {
  const { raffleEnterAliases: aliases } = await repo.getRafflePollSettings(deps.db);
  const entryCost =
    input.entryCost == null ? null : Math.max(0, Math.floor(Number(input.entryCost)));
  const raffle = await repo.createRaffle(deps.db, {
    name: String(input.name ?? 'Raffle'),
    winnerCount: Math.max(1, Math.floor(Number(input.winnerCount ?? 1))),
    subMultiplier: Math.max(1, Number(input.subMultiplier ?? 1)),
    entryCost,
    ...limit(input.durationSeconds),
    winnerMessage: String(input.winnerMessage ?? ''),
  });
  if (!raffle) return null;
  await notifyOverlay(deps, 'raffle', 'raffle.open', {
    id: raffle.id,
    name: raffle.name,
    winnerCount: raffle.winnerCount,
    entryCost: raffle.entryCost,
    endsAt: raffle.endsAt?.toISOString() ?? null,
    aliases,
    entries: 0,
  });
  await say(
    `🎟️ Raffle "${raffle.name}" is open! Type !${aliases[0]} to enter.${
      entryCost ? ` Cost: ${entryCost} points.` : ''
    }`,
  );
  return raffle;
}

/** Draws the winners. null when somebody else closed it at the same moment. */
export async function closeRaffle(deps: Deps, raffle: Raffle, say: Say) {
  const entries = await repo.getRaffleEntries(deps.db, raffle.id);
  const winners = entries.length ? repo.drawWeightedWinners(entries, raffle.winnerCount) : [];
  const closed = await repo.closeRaffle(deps.db, raffle.id);
  if (!closed) return null;
  recordRaffleWinners(closed.name, winners.length);

  const names = winners.map((w) => w.displayName ?? w.username).join(', ');
  const message = closed.winnerMessage?.replace(/\{winners\}/g, names) ?? '';
  await notifyOverlay(deps, 'raffle', 'raffle.winner', {
    id: closed.id,
    name: closed.name,
    winners: winners.map((w) => ({
      username: w.username,
      displayName: w.displayName,
      platform: w.platform,
    })),
  });
  await notifyOverlay(deps, 'raffle', 'raffle.close', {
    id: closed.id,
    name: closed.name,
    entryCount: entries.length,
  });
  await say(
    `🎉 Raffle "${closed.name}" winner${winners.length === 1 ? '' : 's'}: ${names || 'no one'}. ${message}`.trim(),
  );
  return { raffle: closed, winners, entries };
}

export async function cancelRaffle(deps: Deps, raffle: Raffle, say: Say): Promise<void> {
  await repo.cancelRaffle(deps.db, raffle.id);
  await notifyOverlay(deps, 'raffle', 'raffle.cancel', { id: raffle.id, name: raffle.name });
  await say(`Raffle "${raffle.name}" cancelled.`);
}

/** null when one is open already. */
export async function openPoll(
  deps: Deps,
  input: {
    question?: unknown;
    options: string[];
    subMultiplier?: unknown;
    durationSeconds?: unknown;
  },
  say: Say,
): Promise<Poll | null> {
  const { pollVoteAliases: aliases } = await repo.getRafflePollSettings(deps.db);
  const poll = await repo.createPoll(deps.db, {
    question: String(input.question ?? 'Poll'),
    options: input.options,
    subMultiplier: Math.max(1, Number(input.subMultiplier ?? 1)),
    ...limit(input.durationSeconds),
    allowMultiple: false,
  });
  if (!poll) return null;
  await notifyOverlay(deps, 'poll', 'poll.open', {
    id: poll.id,
    question: poll.question,
    options: poll.options,
    endsAt: poll.endsAt?.toISOString() ?? null,
    aliases,
    votes: poll.options.map(() => 0),
  });
  const options = poll.options.map((o, i) => `${i + 1}. ${o}`).join(' ');
  await say(`📊 ${poll.question} ${options} — type !${aliases[0]} <number> to vote.`);
  return poll;
}

/** null when somebody else closed it at the same moment. */
export async function closePoll(deps: Deps, poll: Poll, say: Say) {
  const totals = repo.computePollResults(poll, await repo.getPollVotes(deps.db, poll.id));
  const closed = await repo.closePoll(deps.db, poll.id);
  if (!closed) return null;
  const max = Math.max(0, ...totals);
  const winnerIndexes = totals.flatMap((v, i) => (v === max && max > 0 ? [i] : []));
  await notifyOverlay(deps, 'poll', 'poll.close', {
    id: closed.id,
    question: closed.question,
    options: closed.options,
    votes: totals,
    winnerIndexes,
  });
  const result = winnerIndexes.length
    ? `Winner${winnerIndexes.length > 1 ? 's (tie)' : ''}: ${winnerIndexes.map((i) => closed.options[i]).join(', ')}`
    : 'No votes.';
  await say(`📊 Poll closed. ${result}`);
  return { poll: closed, totals };
}

export async function cancelPoll(deps: Deps, poll: Poll, say: Say): Promise<void> {
  await repo.cancelPoll(deps.db, poll.id);
  await notifyOverlay(deps, 'poll', 'poll.cancel', { id: poll.id, question: poll.question });
  await say(`Poll "${poll.question}" cancelled.`);
}

/** Closes what was opened for a limited time and is over. */
export async function closeDue(deps: Deps, now = new Date()): Promise<void> {
  const [raffle, poll] = await Promise.all([
    repo.getOpenRaffle(deps.db),
    repo.getOpenPoll(deps.db),
  ]);
  if (raffle?.endsAt && raffle.endsAt <= now) await closeRaffle(deps, raffle, sayEverywhere(deps));
  if (poll?.endsAt && poll.endsAt <= now) await closePoll(deps, poll, sayEverywhere(deps));
}

const CLOSE_POLL_MS = 1_000;

export function startCloseDueLoop(deps: Deps): NodeJS.Timeout {
  let running = false;
  return setInterval(() => {
    if (running) return;
    running = true;
    closeDue(deps)
      .catch((error) => log.error('could not close a raffle or poll that is over', { error }))
      .finally(() => {
        running = false;
      });
  }, CLOSE_POLL_MS);
}
