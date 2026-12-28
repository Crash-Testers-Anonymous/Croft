/**
 * Boss fight: chat attacks a shared health bar against the clock. Beat it and the reward pool is
 * split by damage done; if it escapes (or the fight is called off) attack costs are refunded.
 */
import { gamePlayers } from '@streamtool/db';
import { MAX_RETURN, type StreamEvent } from '@streamtool/shared';
import { asc, desc, eq, sql } from 'drizzle-orm';
import {
  claimEvent,
  clock,
  creditPoints,
  endRound,
  type GameDeps,
  getSettings,
  insertOpenRound,
  isScreenSafe,
  lastEndedAt,
  lockOpenRound,
  originOf,
  pushRound,
  type Round,
  recordPlay,
  refuse,
  roll,
  rollBetween,
  say,
  screenName,
  spendPoints,
  type Tx,
  updateRound,
  viewerFrom,
  withinLimits,
} from './common.js';

const BOSS_NAMES = ['Glitch Hydra', 'Lag Dragon', 'The Buffer King', 'Neon Kraken', 'Static Golem'];
const MAX_BOSS_NAME = 32;

export async function startBoss(
  deps: GameDeps,
  event: StreamEvent,
  requestedName = '',
): Promise<{ ok: boolean; error?: string }> {
  const settings = await getSettings(deps.db, 'boss');
  if (!settings.enabled) return { ok: false, error: 'The boss fight is switched off.' };
  const asked = requestedName.trim().slice(0, MAX_BOSS_NAME);
  const name =
    asked && (await isScreenSafe(deps.db, asked))
      ? asked
      : BOSS_NAMES[Math.floor(roll(deps) * BOSS_NAMES.length)];
  const { bossHp, fightSeconds, restSeconds } = settings.values;
  const now = clock(deps);

  const result = await deps.db.transaction(async (tx) => {
    const last = await lastEndedAt(tx, 'boss');
    if (last && now.getTime() - last.getTime() < restSeconds * 1000) {
      return { error: 'The last boss only just left. Try again shortly.' };
    }
    if (!(await claimEvent(tx, 'boss', event, ':start'))) return { error: undefined };
    const round = await insertOpenRound(tx, {
      game: 'boss',
      lane: 'boss',
      state: { name, hp: bossHp, maxHp: bossHp, phase: 'fighting', top: [] },
      secret: { origin: originOf(event) },
      endsAt: new Date(now.getTime() + fightSeconds * 1000),
    });
    return round ? { round } : { error: 'A boss fight is already on.' };
  });
  if (!result.round) return { ok: false, error: result.error };
  await pushRound(deps, result.round);
  await say(deps.publisher, event, `👹 ${name} appears! Type !attack to fight (${fightSeconds}s).`);
  return { ok: true };
}

async function attackers(tx: Tx, roundId: number) {
  return tx
    .select()
    .from(gamePlayers)
    .where(eq(gamePlayers.roundId, roundId))
    .orderBy(desc(gamePlayers.score), asc(gamePlayers.id));
}

/**
 * The pool split by damage, to the last point: what rounding or a player's `most` leaves over goes to
 * the others. Only when everybody has their most is anything left. `players` have the best first.
 */
export function splitPool(pool: number, players: { score: number; most: number }[]): number[] {
  const points = players.map(() => 0);
  let left = pool;
  while (left > 0) {
    const open = players.flatMap((p, i) => (p.score > 0 && points[i] < p.most ? [i] : []));
    if (open.length === 0) break;
    const total = open.reduce((sum, i) => sum + players[i].score, 0);
    const round = left;
    for (const i of open) {
      // At least one, so that a rest smaller than the number of players goes out too.
      const share = Math.max(1, Math.floor((round * players[i].score) / total));
      const got = Math.min(share, players[i].most - points[i], left);
      points[i] += got;
      left -= got;
    }
  }
  return points;
}

/** Ends a fight: pays the pool by damage, or refunds what was spent. */
export async function finishBoss(
  tx: Tx,
  round: Round,
  outcome: 'won' | 'escaped' | 'cancelled',
  rewardPool: number,
  now: Date,
): Promise<Round> {
  const players = await attackers(tx, round.id);
  // Attacks that cost points must not be a way to make points.
  const most = (stake: number) => (stake ? Math.floor(stake * MAX_RETURN) : rewardPool);
  const shares = splitPool(
    rewardPool,
    players.map((p) => ({ score: p.score, most: most(p.stake) })),
  );
  const results: { name: string; points: number }[] = [];
  for (const [i, p] of players.entries()) {
    const points = outcome === 'won' ? shares[i] : p.stake;
    await creditPoints(tx, p, points, outcome === 'won' ? 'boss-reward' : 'boss-refund');
    results.push({ name: p.screenName, points });
  }
  return endRound(
    tx,
    round,
    outcome === 'won'
      ? {
          phase: outcome,
          rewards: results.slice(0, 5),
          paid: shares.reduce((sum, n) => sum + n, 0),
        }
      : { phase: outcome, rewards: [] },
    now,
    outcome === 'cancelled' ? 'cancelled' : 'done',
  );
}

export async function attackBoss(deps: GameDeps, event: StreamEvent): Promise<void> {
  const viewer = viewerFrom(event);
  if (!viewer) return;
  const settings = await getSettings(deps.db, 'boss');
  if (!settings.enabled) return;
  const name = await screenName(deps.db, viewer);
  const { attackCost, minDamage, maxDamage, rewardPool } = settings.values;
  const now = clock(deps);

  const result = await deps.db.transaction(async (tx) => {
    const round = await lockOpenRound(tx, 'boss');
    if (!round?.endsAt || round.endsAt <= now) return null;
    if (!(await claimEvent(tx, 'boss', event))) return null;
    if (!(await withinLimits(tx, 'boss', viewer, settings, now))) return null;
    if (!(await spendPoints(tx, viewer, attackCost, 'boss-attack'))) return { broke: true };

    const hp = Number(round.state.hp);
    const damage = Math.min(hp, rollBetween(deps, minDamage, maxDamage));
    await tx
      .insert(gamePlayers)
      .values({
        roundId: round.id,
        platform: viewer.platform,
        userId: viewer.userId,
        username: viewer.username,
        screenName: name,
        stake: attackCost,
        score: damage,
      })
      .onConflictDoUpdate({
        target: [gamePlayers.roundId, gamePlayers.platform, gamePlayers.userId],
        set: {
          stake: sql`${gamePlayers.stake} + ${attackCost}`,
          score: sql`${gamePlayers.score} + ${damage}`,
        },
      });
    await recordPlay(tx, 'boss', viewer, now);

    const top = (await attackers(tx, round.id))
      .slice(0, 5)
      .map((p) => ({ name: p.screenName, damage: p.score }));
    const updated = await updateRound(tx, round.id, {
      state: { ...round.state, hp: hp - damage, top, lastHit: { name, damage } },
    });
    if (hp - damage > 0) return { round: updated };
    return { round: await finishBoss(tx, updated, 'won', rewardPool, now), won: true };
  });

  if (!result) return;
  if (result.broke) {
    await refuse(deps, event, `${viewer.username}, an attack costs ${attackCost} points.`);
    return;
  }
  if (!result.round) return;
  await pushRound(deps, result.round);
  if (result.won) {
    await say(
      deps.publisher,
      event,
      `⚔️ ${String(result.round.state.name)} is defeated! ${Number(result.round.state.paid)} points are shared by the attackers.`,
    );
  }
}

/** Time is up. */
export async function settleBoss(deps: GameDeps): Promise<void> {
  const now = clock(deps);
  const done = await deps.db.transaction(async (tx) => {
    const round = await lockOpenRound(tx, 'boss');
    if (!round?.endsAt || round.endsAt > now) return null;
    return finishBoss(tx, round, 'escaped', 0, now);
  });
  if (!done) return;
  await pushRound(deps, done);
  const origin = (done.secret as { origin: StreamEvent }).origin;
  await say(deps.publisher, origin, `💨 ${String(done.state.name)} got away!`);
}
