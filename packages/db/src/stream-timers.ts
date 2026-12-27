/**
 * The subathon clock and the screen countdown. Both are kept as an end time in Postgres, so they
 * survive a restart of any service. core (chat commands) and overlays (support events, dashboard)
 * both change them, under a row lock.
 */
import { eq } from 'drizzle-orm';
import type { Database } from './client.js';
import { overlaySettings, screenCountdown, subathonState } from './schema.js';

export type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];

/** Defaults of the subathon overlay's dashboard settings. */
export const SUBATHON_DEFAULTS = {
  initialMinutes: 60,
  maxHours: 24,
  secondsSub: 60,
  secondsSubTier2: 120,
  secondsSubTier3: 300,
  secondsGiftSub: 60,
  secondsPer100Bits: 60,
  secondsPerTip: 12,
  secondsPerSuperchat: 12,
  secondsPer100Coins: 30,
};
export type SubathonRules = typeof SUBATHON_DEFAULTS;

export interface SubathonClock {
  status: 'idle' | 'running' | 'paused';
  endsAt: Date | null;
  remainingMs: number;
  grantedMs: number;
  startedAt: Date | null;
  /** Earned time short of a whole second. */
  carryMs: number;
}

export const IDLE_CLOCK: SubathonClock = {
  status: 'idle',
  endsAt: null,
  remainingMs: 0,
  grantedMs: 0,
  startedAt: null,
  carryMs: 0,
};

export type SubathonCommand =
  | { command: 'start'; ms?: number }
  | { command: 'pause' | 'resume' | 'stop' }
  | { command: 'add'; ms: number };

export interface SubathonResult {
  clock: SubathonClock;
  addedMs: number;
  /** Why nothing changed. */
  error?: string;
}

export function remainingMs(clock: SubathonClock, now: number): number {
  if (clock.status === 'paused') return clock.remainingMs;
  if (clock.status !== 'running' || !clock.endsAt) return 0;
  return Math.max(0, clock.endsAt.getTime() - now);
}

/** Settings may be fractions; the database keeps whole milliseconds. */
const maxMs = (rules: SubathonRules) => Math.round(rules.maxHours * 3_600_000);

/** Adds (or with a negative `ms` removes) time, as of `at`: the moment the support happened, which
 * may be earlier than now when a service was down. */
function addTime(
  clock: SubathonClock,
  ms: number,
  rules: SubathonRules,
  at: number,
): SubathonResult {
  const refuse = (error: string) => ({ clock, addedMs: 0, error });
  if (clock.status === 'idle') return refuse('No subathon is running.');
  if (clock.status === 'running' && remainingMs(clock, at) === 0) {
    return refuse('The subathon has ended.');
  }
  const room = Math.max(0, maxMs(rules) - clock.grantedMs);
  ms = Math.round(ms);
  const addedMs = ms >= 0 ? Math.min(ms, room) : Math.max(ms, -remainingMs(clock, at));
  if (addedMs === 0) return refuse('The subathon is at its maximum length.');
  const next = { ...clock, grantedMs: clock.grantedMs + addedMs };
  if (clock.status === 'paused') next.remainingMs += addedMs;
  else next.endsAt = new Date((clock.endsAt as Date).getTime() + addedMs);
  return { clock: next, addedMs };
}

export function applySubathon(
  clock: SubathonClock,
  cmd: SubathonCommand,
  rules: SubathonRules,
  now: number,
): SubathonResult {
  const refuse = (error: string) => ({ clock, addedMs: 0, error });
  const ended = clock.status === 'running' && remainingMs(clock, now) === 0;
  switch (cmd.command) {
    case 'start': {
      if (clock.status !== 'idle' && !ended) return refuse('A subathon is already running.');
      const ms = Math.min(Math.round(cmd.ms ?? rules.initialMinutes * 60_000), maxMs(rules));
      if (!(ms > 0)) return refuse('The starting time must be more than zero.');
      return {
        clock: {
          status: 'running',
          endsAt: new Date(now + ms),
          remainingMs: 0,
          grantedMs: ms,
          startedAt: new Date(now),
          carryMs: 0,
        },
        addedMs: 0,
      };
    }
    case 'pause':
      if (clock.status !== 'running' || ended) return refuse('The subathon is not running.');
      return {
        clock: {
          ...clock,
          status: 'paused',
          endsAt: null,
          remainingMs: remainingMs(clock, now),
        },
        addedMs: 0,
      };
    case 'resume':
      if (clock.status !== 'paused') return refuse('The subathon is not paused.');
      return {
        clock: {
          ...clock,
          status: 'running',
          endsAt: new Date(now + clock.remainingMs),
          remainingMs: 0,
        },
        addedMs: 0,
      };
    case 'stop':
      return { clock: { ...IDLE_CLOCK }, addedMs: 0 };
    case 'add':
      return addTime(clock, cmd.ms, rules, now);
  }
}

/** Time earned by a support event. Events from before this subathon started never count. */
export function applySupport(
  clock: SubathonClock,
  seconds: number,
  rules: SubathonRules,
  occurredAt: number,
): SubathonResult {
  if (seconds <= 0 || !clock.startedAt || occurredAt < clock.startedAt.getTime()) {
    return { clock, addedMs: 0 };
  }
  const earned = clock.carryMs + seconds * 1000;
  const whole = Math.floor((earned + 1e-6) / 1000) * 1000;
  const next = { ...clock, carryMs: Math.max(0, earned - whole) };
  if (whole === 0) return { clock: next, addedMs: 0 };
  const result = addTime(next, whole, rules, occurredAt);
  return result.error ? { ...result, clock } : result;
}

export interface SubathonSnapshot {
  status: 'idle' | 'running' | 'paused' | 'finished';
  endsAt: string | null;
  remainingMs: number;
  serverNow: string;
}

export function subathonSnapshot(clock: SubathonClock, now = Date.now()): SubathonSnapshot {
  const left = remainingMs(clock, now);
  return {
    status: clock.status === 'running' && left === 0 ? 'finished' : clock.status,
    endsAt: clock.endsAt?.toISOString() ?? null,
    remainingMs: left,
    serverNow: new Date(now).toISOString(),
  };
}

const ROW_ID = 1;

export async function loadSubathonRules(db: Database | Tx): Promise<SubathonRules> {
  const [row] = await db
    .select()
    .from(overlaySettings)
    .where(eq(overlaySettings.overlay, 'subathon'));
  const rules = { ...SUBATHON_DEFAULTS };
  for (const key of Object.keys(rules) as (keyof SubathonRules)[]) {
    const value = row?.settings?.[key];
    if (typeof value === 'number' && Number.isFinite(value) && value >= 0) rules[key] = value;
  }
  return rules;
}

export async function getSubathon(db: Database | Tx): Promise<SubathonClock> {
  const [row] = await db.select().from(subathonState).where(eq(subathonState.id, ROW_ID));
  return (row as SubathonClock | undefined) ?? { ...IDLE_CLOCK };
}

/** Read-modify-write of the clock under a row lock, so two writers never lose each other's time. */
export async function updateSubathon(
  db: Database | Tx,
  change: (clock: SubathonClock) => SubathonResult,
): Promise<SubathonResult> {
  return db.transaction(async (tx) => {
    await tx.insert(subathonState).values({ id: ROW_ID }).onConflictDoNothing();
    const [row] = await tx
      .select()
      .from(subathonState)
      .where(eq(subathonState.id, ROW_ID))
      .for('update');
    const result = change(row as SubathonClock);
    if (!result.error) {
      const { status, endsAt, remainingMs: left, grantedMs, startedAt, carryMs } = result.clock;
      await tx
        .update(subathonState)
        .set({
          status,
          endsAt,
          remainingMs: left,
          grantedMs,
          startedAt,
          carryMs,
          updatedAt: new Date(),
        })
        .where(eq(subathonState.id, ROW_ID));
    }
    return result;
  });
}

export async function controlSubathon(
  db: Database,
  cmd: SubathonCommand,
  now = Date.now(),
): Promise<SubathonResult> {
  const rules = await loadSubathonRules(db);
  return updateSubathon(db, (clock) => applySubathon(clock, cmd, rules, now));
}

/** "90s", "5m", "1h30m", "2:30" (minutes:seconds), "1:00:00" or a plain number of minutes; a
 * leading "-" takes time away. null when it is none of these. */
export function parseDuration(text: string): number | null {
  const match = text
    .trim()
    .toLowerCase()
    .match(/^([+-])?(.+)$/);
  if (!match) return null;
  const [, sign, body] = match;
  let seconds: number;
  if (/^\d+(\.\d+)?$/.test(body)) {
    seconds = Number(body) * 60;
  } else if (/^\d+(:\d{2}){1,2}$/.test(body)) {
    seconds = body.split(':').reduce((total, part) => total * 60 + Number(part), 0);
  } else {
    const units = body.match(/^(?:(\d+)h)?(?:(\d+)m(?:in)?)?(?:(\d+)s)?$/);
    if (!units) return null;
    seconds = Number(units[1] ?? 0) * 3600 + Number(units[2] ?? 0) * 60 + Number(units[3] ?? 0);
  }
  if (!Number.isFinite(seconds) || seconds > 366 * 86_400) return null;
  return Math.round(seconds * 1000) * (sign === '-' ? -1 : 1);
}

export interface CountdownSnapshot {
  endsAt: string | null;
  serverNow: string;
}

export async function getCountdown(db: Database): Promise<CountdownSnapshot> {
  const [row] = await db.select().from(screenCountdown).where(eq(screenCountdown.id, ROW_ID));
  return { endsAt: row?.endsAt?.toISOString() ?? null, serverNow: new Date().toISOString() };
}

/** `ms` from now; null or 0 clears the countdown. */
export async function setCountdown(db: Database, ms: number | null): Promise<CountdownSnapshot> {
  const endsAt = ms && ms > 0 ? new Date(Date.now() + ms) : null;
  await db
    .insert(screenCountdown)
    .values({ id: ROW_ID, endsAt })
    .onConflictDoUpdate({ target: screenCountdown.id, set: { endsAt } });
  return { endsAt: endsAt?.toISOString() ?? null, serverNow: new Date().toISOString() };
}
