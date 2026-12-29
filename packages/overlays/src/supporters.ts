/** Recent, latest and top supporters for the event list, labels and stream screens. */
import {
  type Database,
  isSessionStale,
  notHidden,
  streamSessions,
  supportEvents,
} from '@streamtool/db';
import { and, desc, eq, gte, inArray, isNull, lt, ne, or, sql } from 'drizzle-orm';
import { blockedWords, isBlockedName } from './name-filter.js';
import type { SupportKind } from './support.js';
import { getTipCupConfig } from './tip-cup.js';

export type TopScope = 'stream' | 'all-time';

export interface SupporterEntry {
  id: number;
  kind: SupportKind;
  platform: string;
  name: string;
  quantity: number;
  money: number;
}

export interface Top {
  name: string;
  total: number;
}

export interface Supporters {
  recent: SupporterEntry[];
  latest: Partial<Record<'follow' | 'sub' | 'gifter' | 'bits' | 'tip' | 'raid', SupporterEntry>>;
  top: { tipper: Top | null; cheerer: Top | null; gifter: Top | null };
  unit: string;
}

const RECENT = 30;
/** Extra rows read so that blocked names can be left out. */
const SPARE = 70;

const LATEST: Record<keyof Supporters['latest'], SupportKind[]> = {
  follow: ['follow'],
  sub: ['sub'],
  gifter: ['gift_sub'],
  bits: ['bits'],
  tip: ['tip', 'superchat'],
  raid: ['raid'],
};

/** Start of the running stream, else of the last one. */
async function streamStart(db: Database): Promise<Date> {
  const open = await db
    .select({ at: streamSessions.startedAt, lastSeenAt: streamSessions.lastSeenAt })
    .from(streamSessions)
    .where(isNull(streamSessions.endedAt))
    .orderBy(streamSessions.startedAt);
  // A missed stream end leaves its session open; that one is not running any more.
  const live = open.find((s) => !isSessionStale(s.lastSeenAt));
  if (live) return live.at;
  const [last] = await db
    .select({ at: streamSessions.startedAt })
    .from(streamSessions)
    .orderBy(desc(streamSessions.startedAt))
    .limit(1);
  return last?.at ?? new Date(0);
}

const KINDS: SupportKind[] = [
  'follow',
  'sub',
  'gift_sub',
  'bits',
  'superchat',
  'tip',
  'coins',
  'raid',
];

/** `?kinds=follow,tip`: the kinds the recent list holds; all when not given. */
export function parseKinds(query: unknown): SupportKind[] | undefined {
  if (typeof query !== 'string') return undefined;
  const asked = query.split(',');
  return KINDS.filter((kind) => asked.includes(kind));
}

export async function getSupporters(
  db: Database,
  scope: TopScope,
  kinds?: SupportKind[],
): Promise<Supporters> {
  const [words, since, tipCup] = await Promise.all([
    blockedWords(db),
    scope === 'stream' ? streamStart(db) : new Date(0),
    getTipCupConfig(db),
  ]);
  const visible = and(
    eq(supportEvents.hidden, false),
    notHidden(supportEvents),
    or(isNull(supportEvents.hiddenUntil), lt(supportEvents.hiddenUntil, new Date())),
  );

  async function entries(limit: number, kinds?: SupportKind[]): Promise<SupporterEntry[]> {
    const rows = await db
      .select()
      .from(supportEvents)
      .where(and(visible, kinds ? inArray(supportEvents.kind, kinds) : undefined))
      .orderBy(desc(supportEvents.id))
      .limit(limit + SPARE);
    return rows
      .filter((r) => !isBlockedName(words, r.displayName, r.username))
      .slice(0, limit)
      .map((r) => ({
        id: r.id,
        kind: r.kind as SupportKind,
        platform: r.platform,
        name: r.displayName,
        quantity: r.quantity,
        money: r.money,
      }));
  }

  async function top(kinds: SupportKind[], column: 'money' | 'quantity'): Promise<Top | null> {
    const total = sql`sum(${supportEvents[column]}::numeric)`;
    const rows = await db
      .select({
        name: sql<string>`max(${supportEvents.displayName})`,
        username: sql<string>`max(${supportEvents.username})`,
        total: total.mapWith(Number),
      })
      .from(supportEvents)
      .where(
        and(
          visible,
          inArray(supportEvents.kind, kinds),
          gte(supportEvents.occurredAt, since),
          ne(supportEvents.userId, ''), // anonymous gifts have no one to credit
        ),
      )
      .groupBy(supportEvents.platform, supportEvents.userId)
      .orderBy(desc(total))
      .limit(SPARE);
    // a total of 0 is only tips in a currency without a rate
    const best = rows.find((r) => r.total > 0 && !isBlockedName(words, r.name, r.username));
    return best ? { name: best.name, total: Math.round(best.total * 100) / 100 } : null;
  }

  const keys = Object.keys(LATEST) as (keyof Supporters['latest'])[];
  const [recent, latest, tipper, cheerer, gifter] = await Promise.all([
    kinds?.length === 0 ? [] : entries(RECENT, kinds),
    Promise.all(keys.map(async (key) => [key, (await entries(1, LATEST[key]))[0]] as const)),
    top(['tip', 'superchat'], 'money'),
    top(['bits'], 'quantity'),
    top(['gift_sub'], 'quantity'),
  ]);
  return {
    recent,
    latest: Object.fromEntries(latest),
    top: { tipper, cheerer, gifter },
    unit: tipCup.unitLabel,
  };
}
