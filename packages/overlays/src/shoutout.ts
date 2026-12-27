/**
 * The shoutout queue (table shoutout_queue, so it survives a restart): takes requests, looks up
 * the channel when its turn comes and pushes one card at a time to the shoutout overlay.
 */
import { type Database, shoutoutQueue } from '@streamtool/db';
import { createLogger, type StreamEvent } from '@streamtool/shared';
import { and, asc, eq, gt, inArray, lt, ne, or } from 'drizzle-orm';
import { getSettings } from './settings.js';
import { isFriend, recordSeen } from './shoutout-friends.js';
import {
  cardLength,
  isRepeat,
  MAX_WAITING,
  nextAction,
  REPEAT_MS,
  requestFor,
  type ShoutoutRequest,
} from './shoutout-rules.js';
import { fetchShoutoutInfo } from './twitch-client.js';
import { isBlocked, nameAllowed } from './viewer-filter.js';
import { connectedOverlayNames, pushToOverlay } from './ws-server.js';

const log = createLogger('overlays');
const KEEP_DONE_MS = 7 * 24 * 60 * 60_000;

// One at a time: two callers must not both see an idle queue and start two cards.
let chain: Promise<unknown> = Promise.resolve();
function serial<T>(job: () => Promise<T>): Promise<T> {
  const next = chain.then(job, job);
  chain = next.catch(() => {});
  return next;
}

const active = ne(shoutoutQueue.status, 'done');

/** false when it was refused (blocked, banned name, already queued, queue full). */
export function enqueueShoutout(db: Database, request: ShoutoutRequest): Promise<boolean> {
  return serial(async () => {
    const login = request.login.trim().replace(/^@/, '').slice(0, 40);
    const displayName = (request.displayName || login).slice(0, 40);
    if (!login || !nameAllowed(displayName) || isBlocked(request.userId || login)) return false;
    const now = Date.now();
    await db.delete(shoutoutQueue).where(lt(shoutoutQueue.createdAt, new Date(now - KEEP_DONE_MS)));
    const rows = await db
      .select()
      .from(shoutoutQueue)
      .where(or(active, gt(shoutoutQueue.createdAt, new Date(now - REPEAT_MS))));
    if (isRepeat(rows, { ...request, login }, now)) return false;
    if (rows.filter((r) => r.status === 'queued').length >= MAX_WAITING) {
      log.warn('shoutout queue full, dropping', { login });
      return false;
    }
    await db.insert(shoutoutQueue).values({
      platform: request.platform,
      login,
      displayName,
      avatarUrl: request.avatarUrl ?? null,
      reason: request.reason,
    });
    return true;
  });
}

async function buildCard(
  row: typeof shoutoutQueue.$inferSelect,
  settings: Record<string, unknown>,
) {
  const info = row.platform === 'twitch' ? await fetchShoutoutInfo(row.login) : null;
  return {
    id: row.id,
    platform: row.platform,
    reason: row.reason,
    displayName: info?.displayName ?? row.displayName,
    avatarUrl: info?.avatarUrl ?? row.avatarUrl,
    game: info?.game || null,
    clip: info?.clip ?? null,
    seconds: cardLength(info?.clip ?? null, settings),
  };
}

/** Finishes what is over and starts the next card if the overlay is free. */
export function tickShoutouts(db: Database): Promise<void> {
  return serial(async () => {
    const rows = await db.select().from(shoutoutQueue).where(active).orderBy(asc(shoutoutQueue.id));
    if (rows.length === 0) return;
    const settings = await getSettings(db, 'shoutout');
    const open = connectedOverlayNames().includes('shoutout');
    const longest = Math.max(Number(settings.seconds) + 2, Number(settings.cardSeconds));
    const { finish, start } = nextAction(rows, Date.now(), longest, open);
    if (finish.length > 0) {
      await db
        .update(shoutoutQueue)
        .set({ status: 'done' })
        .where(inArray(shoutoutQueue.id, finish));
    }
    const row = rows.find((r) => r.id === start);
    if (!row) return;
    const card = await buildCard(row, settings);
    await db
      .update(shoutoutQueue)
      .set({ status: 'playing', startedAt: new Date(), card })
      .where(eq(shoutoutQueue.id, row.id));
    if (pushToOverlay('shoutout', 'shoutout.show', { card }) === 0) {
      // closed while we looked the channel up: keep it waiting
      await db
        .update(shoutoutQueue)
        .set({ status: 'queued', startedAt: null })
        .where(eq(shoutoutQueue.id, row.id));
    }
  });
}

export async function finishShoutout(db: Database, id: number): Promise<void> {
  await serial(() =>
    db
      .update(shoutoutQueue)
      .set({ status: 'done' })
      .where(and(eq(shoutoutQueue.id, id), eq(shoutoutQueue.status, 'playing'))),
  );
  await tickShoutouts(db);
}

export async function currentShoutout(db: Database) {
  const [row] = await db
    .select()
    .from(shoutoutQueue)
    .where(eq(shoutoutQueue.status, 'playing'))
    .limit(1);
  return row?.card ?? null;
}

/** Raiders and first-time friends, when switched on. Never throws into the event loop. */
export async function shoutoutFromEvent(db: Database, event: StreamEvent): Promise<void> {
  if (event.type !== 'raid' && event.type !== 'chat.first_message') return;
  try {
    let friend = false;
    if (event.type === 'chat.first_message') {
      await recordSeen(db, event);
      friend = await isFriend(db, event.platform, event.source.userId);
    }
    const request = requestFor(event, await getSettings(db, 'shoutout'), friend);
    if (request && (await enqueueShoutout(db, request))) await tickShoutouts(db);
  } catch (err) {
    log.error('automatic shoutout failed', { error: err });
  }
}
