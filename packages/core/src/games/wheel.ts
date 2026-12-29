/**
 * The prize wheel. The winner is drawn here when the spin is accepted; the overlay only animates
 * towards it. The result is announced, and any linked action run, once the spin has played out.
 * A spin requested while another is turning waits its turn instead of being lost.
 */
import {
  gameRounds,
  loadTheme,
  overlaySettings,
  prizeWheels,
  raffleEntries,
  raffles,
} from '@streamtool/db';
import {
  createLogger,
  MAX_WHEEL_ENTRIES,
  type StreamEvent,
  type WheelEntry,
  wheelColors,
} from '@streamtool/shared';
import { and, asc, eq, ilike, sql } from 'drizzle-orm';
import {
  claimEvent,
  clock,
  endRound,
  type GameDeps,
  getSettings,
  insertOpenRound,
  isBlocked,
  lastEndedAt,
  lockOpenRound,
  originOf,
  pickWeighted,
  pushRound,
  type Round,
  recordPlay,
  roll,
  say,
  screenName,
  updateRound,
  viewerFrom,
  withinLimits,
} from './common.js';

const log = createLogger('core');

export type Wheel = typeof prizeWheels.$inferSelect;

/** A raffle entrant behind a slice: kept on the server with the round. */
export interface Entrant {
  platform: string;
  userId: string;
  username: string;
  displayName: string;
}
type Slice = WheelEntry & { who?: Entrant };

export const MAX_QUEUED_SPINS = 20;
/** Spins in a row when a prize action spins the wheel again: the first one counts. */
export const MAX_SPIN_CHAIN = 5;

export async function findWheel(
  deps: GameDeps,
  ref: { id?: number; name?: string },
): Promise<Wheel | null> {
  const query = deps.db.select().from(prizeWheels);
  const [wheel] = ref.id
    ? await query.where(eq(prizeWheels.id, ref.id)).limit(1)
    : ref.name
      ? // The name is compared, not used as a pattern: % and _ from chat are escaped.
        await query.where(ilike(prizeWheels.name, ref.name.replace(/[\\%_]/g, '\\$&'))).limit(1)
      : await query.orderBy(asc(prizeWheels.id)).limit(1);
  return wheel ?? null;
}

export async function wheelSlices(deps: GameDeps, wheel: Wheel): Promise<Slice[]> {
  if (wheel.source !== 'raffle') return wheel.entries.filter((e) => e.weight > 0);
  const rows = await deps.db
    .select({ entry: raffleEntries })
    .from(raffleEntries)
    .innerJoin(raffles, eq(raffles.id, raffleEntries.raffleId))
    .where(eq(raffles.status, 'open'))
    .orderBy(asc(raffleEntries.id));
  const colors = wheelColors(await loadTheme(deps.db));
  const slices: Slice[] = [];
  for (const { entry } of rows) {
    if (await isBlocked(deps.db, entry, clock(deps))) continue;
    const who: Entrant = {
      platform: entry.platform,
      userId: entry.userId,
      username: entry.username,
      displayName: entry.displayName ?? entry.username,
    };
    slices.push({
      who,
      label: await screenName(deps.db, { ...who, userLevel: 'everyone' }),
      weight: entry.weight,
      color: colors[slices.length % colors.length],
      actionId: null,
    });
  }
  return slices;
}

/** The slices to draw when there are too many to read, always including the winner. */
export function visibleSlices(
  deps: GameDeps,
  slices: Slice[],
  winner: number,
): { slices: Slice[]; winner: number } {
  if (slices.length <= MAX_WHEEL_ENTRIES) return { slices, winner };
  const keep = new Set([winner]);
  while (keep.size < MAX_WHEEL_ENTRIES) keep.add(Math.floor(roll(deps) * slices.length));
  const order = [...keep].sort((a, b) => a - b);
  return { slices: order.map((i) => slices[i]), winner: order.indexOf(winner) };
}

export interface SpinResult {
  ok: boolean;
  error?: string;
  queued?: boolean;
}

export async function spinWheel(
  deps: GameDeps,
  event: StreamEvent,
  options: { id?: number; name?: string; depth?: number } = {},
): Promise<SpinResult> {
  const settings = await getSettings(deps.db, 'wheel');
  if (!settings.enabled) return { ok: false, error: 'The prize wheel is switched off.' };
  const depth = options.depth ?? 0;
  if (depth >= MAX_SPIN_CHAIN) return { ok: false, error: 'Too many chained spins.' };
  const wheel = await findWheel(deps, options);
  if (!wheel) return { ok: false, error: 'There is no such wheel.' };
  const all = await wheelSlices(deps, wheel);
  if (all.length === 0) {
    return {
      ok: false,
      error:
        wheel.source === 'raffle'
          ? 'Nobody has entered the open raffle.'
          : 'That wheel has no entries.',
    };
  }

  const drawn = pickWeighted(deps, all);
  const shown = visibleSlices(deps, all, drawn);
  const spinSeconds = settings.values.spinSeconds;
  const values = {
    game: 'wheel',
    lane: 'wheel',
    state: {
      wheel: wheel.name,
      slices: shown.slices.map(({ label, color, weight }) => ({ label, color, weight })),
      winner: shown.winner,
      prize: all[drawn].label,
      spinSeconds,
    },
    secret: {
      origin: originOf(event),
      actionId: all[drawn].actionId ?? wheel.actionId,
      depth,
      spinSeconds,
      entrant: all[drawn].who ?? null,
    },
  };

  // The per-viewer limits are for chat spins. A redemption has already been paid for, so it is
  // never turned away here.
  const viewer = viewerFrom(event);
  const command = (event.data as { command?: string } | undefined)?.command;
  const limited = event.type === 'chat.command' && command !== 'redeem' ? viewer : null;

  const result = await deps.db.transaction(async (tx) => {
    // Chained spins reuse the event, so the depth tells them apart from a replay.
    if (!(await claimEvent(tx, 'wheel', event, `:${wheel.id}:${depth}`))) return { skip: true };
    if (limited) {
      if (!(await withinLimits(tx, 'wheel', limited, settings, clock(deps)))) return { skip: true };
      await recordPlay(tx, 'wheel', limited, clock(deps));
    }
    const endsAt = new Date(clock(deps).getTime() + spinSeconds * 1000);
    const open = await insertOpenRound(tx, { ...values, endsAt });
    if (open) return { round: open };
    const [{ count }] = await tx
      .select({ count: sql<number>`count(*)`.mapWith(Number) })
      .from(gameRounds)
      .where(and(eq(gameRounds.lane, 'wheel'), eq(gameRounds.status, 'queued')));
    if (count >= MAX_QUEUED_SPINS) return { full: true };
    await tx.insert(gameRounds).values({ ...values, status: 'queued' });
    return {};
  });
  if (result.skip) return { ok: false };
  if (result.full) return { ok: false, error: 'Too many spins are already waiting.' };
  if (!result.round) return { ok: true, queued: true };
  await pushRound(deps, result.round);
  return { ok: true };
}

export type RunAction = (actionId: number, event: StreamEvent, depth: number) => Promise<void>;

interface SpinSecret {
  origin: StreamEvent;
  actionId: number | null;
  depth: number;
  entrant: Entrant | null;
  actionPending?: boolean;
}

/** What the linked action sees. For a raffle spin it is about the winner, who is both the
 * event's viewer and its target; nothing of the spinner's rank carries over. */
function prizeEvent(secret: SpinSecret, prize: string): StreamEvent {
  const { origin, entrant, depth } = secret;
  const data = { ...origin.data, wheelPrize: prize, wheelDepth: depth + 1 };
  if (!entrant) return { ...origin, data };
  const { platform, userId, username, displayName } = entrant;
  return {
    ...origin,
    platform: platform as StreamEvent['platform'],
    source: { userId, username, displayName },
    data: {
      ...data,
      args: [username],
      targetUsername: username,
      targetUserId: userId,
      userLevel: 'everyone',
    },
  };
}

const actionPending = sql`${gameRounds.secret}->>'actionPending' = 'true'`;

/**
 * Starts the prize actions that are saved as pending, including any left by a restart. Each is
 * claimed by clearing its mark before it starts, so it runs once. It is not waited for: a long
 * action must not hold up the game clock.
 */
export async function runPendingPrizes(deps: GameDeps, runAction: RunAction): Promise<void> {
  const pending = await deps.db
    .select({ id: gameRounds.id })
    .from(gameRounds)
    .where(and(eq(gameRounds.game, 'wheel'), eq(gameRounds.status, 'done'), actionPending))
    .orderBy(asc(gameRounds.id));
  for (const { id } of pending) {
    const [round] = await deps.db
      .update(gameRounds)
      .set({ secret: sql`${gameRounds.secret} - 'actionPending'` })
      .where(and(eq(gameRounds.id, id), actionPending))
      .returning();
    if (!round) continue;
    const secret = round.secret as unknown as SpinSecret;
    if (!secret.actionId) continue;
    const event = prizeEvent(secret, String(round.state.prize));
    runAction(secret.actionId, event, secret.depth + 1).catch((error) =>
      log.error('wheel prize action failed', { error, roundId: id }),
    );
  }
}

/** The spin has played out: save the result, start the linked action and announce it. */
export async function settleWheel(deps: GameDeps, runAction: RunAction): Promise<void> {
  const now = clock(deps);
  const done = await deps.db.transaction(async (tx) => {
    const round = await lockOpenRound(tx, 'wheel');
    if (!round?.endsAt || round.endsAt > now) return null;
    const ended = await endRound(tx, round, {}, now);
    if (!ended.secret.actionId) return ended;
    return updateRound(tx, ended.id, { secret: { ...ended.secret, actionPending: true } });
  });
  await runPendingPrizes(deps, runAction);
  if (!done) return;
  const { origin } = done.secret as unknown as SpinSecret;
  await pushRound(deps, done);
  await say(
    deps.publisher,
    origin,
    `🎡 ${String(done.state.wheel)} landed on: ${String(done.state.prize)}`,
  );
}

/** Starts the oldest waiting spin when nothing is turning. */
export async function promoteSpin(deps: GameDeps): Promise<Round | null> {
  // How long a result stays up is one of the overlay's dashboard settings.
  const [overlay] = await deps.db
    .select({ settings: overlaySettings.settings })
    .from(overlaySettings)
    .where(eq(overlaySettings.overlay, 'wheel'));
  const showSeconds = Number(overlay?.settings.showSeconds ?? 8);
  const next = await deps.db.transaction(async (tx) => {
    if (await lockOpenRound(tx, 'wheel')) return null;
    // Leave the last result on screen before the wheel turns again.
    const last = await lastEndedAt(tx, 'wheel');
    if (last && clock(deps).getTime() - last.getTime() < showSeconds * 1000) return null;
    const [queued] = await tx
      .select()
      .from(gameRounds)
      .where(and(eq(gameRounds.lane, 'wheel'), eq(gameRounds.status, 'queued')))
      .orderBy(asc(gameRounds.id))
      .limit(1)
      .for('update', { skipLocked: true });
    if (!queued) return null;
    const seconds = Number(queued.secret.spinSeconds);
    return updateRound(tx, queued.id, {
      status: 'open',
      endsAt: new Date(clock(deps).getTime() + seconds * 1000),
    });
  });
  if (next) await pushRound(deps, next);
  return next;
}
