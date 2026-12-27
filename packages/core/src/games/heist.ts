/**
 * Heist: viewers stake points to join a crew. When joining closes, random events shift the odds
 * and each member escapes (and is paid) or is caught. Outcomes are decided and paid at that
 * moment; the overlay then plays the story back before chat is told.
 */
import { gamePlayers, gameRounds } from '@streamtool/db';
import { MAX_RETURN, type StreamEvent } from '@streamtool/shared';
import { and, asc, desc, eq } from 'drizzle-orm';
import {
  claimEvent,
  clock,
  creditPoints,
  endRound,
  type GameDeps,
  getSettings,
  insertOpenRound,
  lockOpenRound,
  originOf,
  pushRound,
  type Round,
  recordPlay,
  refuse,
  roll,
  say,
  screenName,
  spendPoints,
  type Tx,
  updateRound,
  viewerFrom,
  withinLimits,
} from './common.js';

export const MAX_CREW = 50;
export const REVEAL_SECONDS = 12;
const EVENTS_PER_HEIST = 3;
/** The longest wait after a heist that never happened. */
const CALLED_OFF_REST_SECONDS = 30;

/** The chance in percent that one member escapes. The ceiling keeps the average return of a
 * stake under 100% whatever the crew size and settings. */
export function escapeChance(
  successPercent: number,
  crewSize: number,
  eventsChange: number,
  payoutPercent: number,
): number {
  const ceiling = Math.min(90, (MAX_RETURN * 10_000) / payoutPercent);
  const chance = successPercent + 3 * (crewSize - 1) + eventsChange;
  return Math.min(ceiling, Math.max(5, chance));
}

/** True while the crew is still resting after the last heist. */
async function resting(tx: Tx, restSeconds: number, now: Date): Promise<boolean> {
  const [last] = await tx
    .select({ endedAt: gameRounds.endedAt, state: gameRounds.state })
    .from(gameRounds)
    .where(and(eq(gameRounds.game, 'heist'), eq(gameRounds.status, 'done')))
    .orderBy(desc(gameRounds.endedAt))
    .limit(1);
  if (!last?.endedAt) return false;
  const rest =
    last.state.phase === 'called-off'
      ? Math.min(restSeconds, CALLED_OFF_REST_SECONDS)
      : restSeconds;
  return now.getTime() - last.endedAt.getTime() < rest * 1000;
}

/** [story, change to every member's chance to escape, in percent] */
export const HEIST_EVENTS: readonly [string, number][] = [
  ['A guard dozed off at the desk.', 10],
  ['Someone left the vault code on a sticky note.', 12],
  ['The getaway driver knows a shortcut.', 8],
  ['A power cut takes the cameras out.', 10],
  ['The disguises are surprisingly convincing.', 6],
  ['A pigeon sets off the alarm.', -12],
  ['The drill battery dies halfway through.', -8],
  ['Someone sneezes in the air vent.', -6],
  ['The floor turns out to be lasers.', -10],
  ['A very good dog is on patrol.', -8],
  ['The map was upside down the whole time.', -10],
  ['Lunch was a mistake. Somebody needs the toilet.', -5],
];

async function crew(tx: Tx, roundId: number) {
  return tx
    .select()
    .from(gamePlayers)
    .where(eq(gamePlayers.roundId, roundId))
    .orderBy(asc(gamePlayers.id));
}

export async function joinHeist(
  deps: GameDeps,
  event: StreamEvent,
  rawAmount: string | undefined,
): Promise<void> {
  const viewer = viewerFrom(event);
  if (!viewer) return;
  const settings = await getSettings(deps.db, 'heist');
  if (!settings.enabled) return;
  const { minBet, maxBet, joinSeconds, restSeconds } = settings.values;
  const amount = Number(rawAmount);
  const reply = (message: string) => refuse(deps, event, `${viewer.username}, ${message}`);
  if (!Number.isInteger(amount) || amount < minBet || amount > maxBet) {
    await reply(`use !heist <${minBet}-${maxBet}> to join.`);
    return;
  }
  const name = await screenName(deps.db, viewer);
  const now = clock(deps);

  let result: { round?: Round; opened?: boolean; refused?: string };
  try {
    result = await deps.db.transaction(async (tx) => {
      if (!(await claimEvent(tx, 'heist', event))) return {};
      let round = await lockOpenRound(tx, 'heist');
      let opened = false;
      if (!round) {
        if (await resting(tx, restSeconds, now)) {
          return { refused: 'the crew is lying low. Try again later.' };
        }
        round = await insertOpenRound(tx, {
          game: 'heist',
          lane: 'heist',
          state: { phase: 'joining', crew: [], pot: 0 },
          secret: { origin: originOf(event) },
          endsAt: new Date(now.getTime() + joinSeconds * 1000),
        });
        // Someone else opened it in this very instant: join theirs.
        if (round) opened = true;
        else round = await lockOpenRound(tx, 'heist');
      }
      if (!round?.endsAt || round.state.phase !== 'joining' || round.endsAt <= now) {
        return { refused: 'this heist is already under way.' };
      }
      const members = await crew(tx, round.id);
      if (members.some((m) => m.platform === viewer.platform && m.userId === viewer.userId)) {
        return { refused: 'you are already in the crew.' };
      }
      if (members.length >= MAX_CREW) return { refused: 'the crew is full.' };
      if (!(await withinLimits(tx, 'heist', viewer, settings, now))) {
        // As with an unaffordable stake: do not leave a heist this viewer just opened.
        throw new Refused('you have to wait before the next heist.');
      }
      if (!(await spendPoints(tx, viewer, amount, 'heist-stake'))) {
        // Thrown, so that a heist this viewer just opened is not left behind empty.
        throw new Refused(`you don't have ${amount} points.`);
      }
      await tx.insert(gamePlayers).values({
        roundId: round.id,
        platform: viewer.platform,
        userId: viewer.userId,
        username: viewer.username,
        screenName: name,
        stake: amount,
      });
      await recordPlay(tx, 'heist', viewer, now);
      const list = [
        ...members.map((m) => ({ name: m.screenName, stake: m.stake })),
        { name, stake: amount },
      ];
      const updated = await updateRound(tx, round.id, {
        state: { ...round.state, crew: list, pot: list.reduce((sum, m) => sum + m.stake, 0) },
      });
      return { round: updated, opened };
    });
  } catch (err) {
    if (!(err instanceof Refused)) throw err;
    result = { refused: err.message };
  }

  if (result.refused) await reply(result.refused);
  if (!result.round) return;
  await pushRound(deps, result.round);
  if (result.opened) {
    await say(
      deps.publisher,
      event,
      `🚨 ${viewer.username} is planning a heist! Type !heist <points> to join (${joinSeconds}s).`,
    );
  }
}

/** Rolls the join back; the message is for the viewer. */
class Refused extends Error {}

export async function refundHeist(tx: Tx, roundId: number): Promise<void> {
  for (const m of await crew(tx, roundId)) await creditPoints(tx, m, m.stake, 'heist-refund');
}

export async function settleHeist(deps: GameDeps): Promise<void> {
  const settings = await getSettings(deps.db, 'heist');
  const { minCrew, successPercent, payoutPercent } = settings.values;
  const now = clock(deps);

  const result = await deps.db.transaction(async (tx) => {
    const round = await lockOpenRound(tx, 'heist');
    if (!round?.endsAt || round.endsAt > now) return null;
    // The story has played out.
    if (round.state.phase === 'escaping') {
      return { round: await endRound(tx, round, { phase: 'over' }, now), over: true };
    }
    const members = await crew(tx, round.id);
    if (members.length < minCrew) {
      await refundHeist(tx, round.id);
      return { round: await endRound(tx, round, { phase: 'called-off' }, now), calledOff: true };
    }

    const pool = [...HEIST_EVENTS];
    const story: string[] = [];
    let change = 0;
    for (let i = 0; i < EVENTS_PER_HEIST; i++) {
      const [[text, shift]] = pool.splice(Math.floor(roll(deps) * pool.length), 1);
      story.push(text);
      change += shift;
    }
    const chance = escapeChance(successPercent, members.length, change, payoutPercent);

    const results: { name: string; escaped: boolean; payout: number }[] = [];
    for (const m of members) {
      const escaped = roll(deps) * 100 < chance;
      const payout = escaped ? Math.floor((m.stake * payoutPercent) / 100) : 0;
      await creditPoints(tx, m, payout, 'heist-reward');
      results.push({ name: m.screenName, escaped, payout });
    }
    const updated = await updateRound(tx, round.id, {
      state: { ...round.state, phase: 'escaping', events: story, results },
      endsAt: new Date(now.getTime() + REVEAL_SECONDS * 1000),
    });
    return { round: updated };
  });

  if (!result) return;
  await pushRound(deps, result.round);
  const origin = (result.round.secret as { origin: StreamEvent }).origin;
  if (result.calledOff) {
    await say(
      deps.publisher,
      origin,
      '🚨 Not enough crew: the heist is off and stakes are refunded.',
    );
    return;
  }
  if (!result.over) return;
  const results = result.round.state.results as {
    name: string;
    escaped: boolean;
    payout: number;
  }[];
  const winners = results.filter((r) => r.escaped);
  await say(
    deps.publisher,
    origin,
    winners.length
      ? `💰 Escaped with the loot: ${winners.map((w) => `${w.name} (+${w.payout})`).join(', ')}`
      : '🚔 The whole crew was caught!',
  );
}
