/**
 * Records follows and support in support_events and applies them to the subathon clock, all in one
 * transaction. It reads the event stream through its own consumer group and relies on the event
 * id's unique index, not a Redis marker, so an event that fails halfway is redelivered and one
 * that was counted is never counted again.
 */
import {
  applySupport,
  type Database,
  loadSubathonRules,
  type SubathonResult,
  subathonSnapshot,
  supportEvents,
  updateSubathon,
} from '@streamtool/db';
import {
  consumeEventsGroup,
  createLogger,
  createRedisClient,
  resolveEventsConsumerName,
  type StreamEvent,
} from '@streamtool/shared';
import { and, eq, sql } from 'drizzle-orm';
import {
  ensureGoals,
  type GoalKind,
  type GoalView,
  goalConfigs,
  goalViews,
  resetGoal,
} from './goals.js';
import { blockedWords, isBlockedName } from './name-filter.js';
import { getSettings } from './settings.js';
import { type Support, subathonSeconds, toSupport } from './support.js';
import { getTipCupConfig } from './tip-cup.js';
import { pushToOverlay } from './ws-server.js';

const log = createLogger('overlays').child({ module: 'support' });

/** Serializes support processing, so goals always see every earlier event. */
const SUPPORT_LOCK_KEY = 727_100_10;
const SUPPORTER_OVERLAYS = ['event-list', 'labels', 'screens'];

export interface Tracked {
  support: Support;
  name: string;
  subathon?: SubathonResult;
  goals: GoalView[];
}

/** null when the event is not support, or has been counted before. */
export async function recordSupport(db: Database, event: StreamEvent): Promise<Tracked | null> {
  const { conversionRates } = await getTipCupConfig(db);
  const support = toSupport(event, conversionRates);
  if (!support) return null;
  const occurredAt = new Date(event.timestamp);
  const name = (event.source.displayName || event.source.username || 'Anonymous').slice(0, 255);

  const goals = goalConfigs(await getSettings(db, 'goals'));

  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(${SUPPORT_LOCK_KEY})`);
    await ensureGoals(tx, goals);
    const inserted = await tx
      .insert(supportEvents)
      .values({
        eventId: event.id,
        platform: event.platform,
        kind: support.kind,
        userId: event.source.userId.slice(0, 255),
        username: event.source.username.slice(0, 255),
        displayName: name,
        quantity: support.quantity,
        tier: support.tier?.slice(0, 16),
        money: support.money,
        occurredAt,
      })
      .onConflictDoNothing({ target: supportEvents.eventId })
      .returning({ id: supportEvents.id });
    if (inserted.length === 0) return null;

    const tracked: Tracked = { support, name, goals: [] };
    const rules = await loadSubathonRules(tx);
    const seconds = subathonSeconds(support, rules);
    if (seconds > 0) {
      tracked.subathon = await updateSubathon(tx, (clock) =>
        applySupport(clock, seconds, rules, occurredAt.getTime()),
      );
    }
    tracked.goals = await goalViews(tx, goals, true);
    return tracked;
  });
}

/** Re-evaluates the goals (after a settings change or a reset) and shows the result. */
export async function refreshGoals(db: Database, reset?: GoalKind): Promise<GoalView[]> {
  const configs = goalConfigs(await getSettings(db, 'goals'));
  const goals = await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(${SUPPORT_LOCK_KEY})`);
    if (reset) await resetGoal(tx, reset);
    await ensureGoals(tx, configs);
    return goalViews(tx, configs, true);
  });
  pushToOverlay('goals', 'goals.update', { goals });
  return goals;
}

/** A banned viewer disappears from the on-screen lists. Their support still counts. */
async function hideViewer(db: Database, platform: string, userId: string): Promise<void> {
  if (!userId) return;
  await db
    .update(supportEvents)
    .set({ hidden: true })
    .where(and(eq(supportEvents.platform, platform), eq(supportEvents.userId, userId)));
}

/** The event list, labels and screens read the lists again when told. */
function supportersChanged(): void {
  for (const overlay of SUPPORTER_OVERLAYS) pushToOverlay(overlay, 'supporters.update', {});
}

export async function handleSupportEvent(db: Database, event: StreamEvent): Promise<void> {
  if (event.type === 'ban') {
    await hideViewer(db, event.platform, event.source.userId);
    return supportersChanged();
  }
  const tracked = await recordSupport(db, event);
  if (!tracked) return;
  supportersChanged();
  const { subathon, support } = tracked;
  if (subathon && subathon.addedMs !== 0) {
    const blocked = isBlockedName(await blockedWords(db), tracked.name, event.source.username);
    pushToOverlay('subathon', 'subathon.update', {
      ...subathonSnapshot(subathon.clock),
      added: {
        seconds: Math.round(subathon.addedMs / 1000),
        name: blocked ? 'Someone' : tracked.name,
        kind: support.kind,
      },
    });
  }
  if (tracked.goals.length) pushToOverlay('goals', 'goals.update', { goals: tracked.goals });
}

export function startSupportTracker(db: Database) {
  const redis = createRedisClient();
  const group = consumeEventsGroup({
    redis,
    groupName: process.env.OVERLAYS_SUPPORT_CONSUMER_GROUP ?? 'overlays-support',
    consumerName: resolveEventsConsumerName('OVERLAYS_CONSUMER_NAME'),
    onEvent: (event) => handleSupportEvent(db, event),
    logger: log,
    dedupTtlSeconds: 0, // support_events is the dedup
    maxDeliveries: 100, // rides out a Postgres outage of about 50 minutes
  });
  group.done.catch((err) => {
    log.error('support consumer group loop failed unrecoverably', { error: err });
    process.exit(1);
  });
  return {
    redis,
    async stop() {
      group.stop();
      await group.done.catch(() => {});
    },
  };
}
