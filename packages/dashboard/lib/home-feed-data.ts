import { notRemoved, schema } from '@streamtool/db';
import { and, desc, gt, inArray } from 'drizzle-orm';
import { core } from '@/lib/core';
import { db } from '@/lib/db';

const RECENT_EVENTS_LIMIT = 40;

export interface HomeFeedData {
  allEventTypes: string[];
  visibleTypes: string[] | null;
  clearedAt: string | null;
  recentEvents: {
    id: number;
    type: string;
    platform: string;
    sourceUserId: string | null;
    sourceUsername: string | null;
    data: unknown;
    createdAt: string;
  }[];
}

/** Backs both the Overview page's first server-rendered paint and the /api/home-feed route the
 * client polls afterward — kept in one place so the two never drift. */
export async function getHomeFeedData(): Promise<HomeFeedData> {
  const [loggedTypesResult, distinctTypeRows, visibleTypesResult, clearedAtResult] =
    await Promise.all([
      // The full set of types core ever logs, including ones with zero rows so far (a
      // freshly-connected platform's `follow` shouldn't have to wait for its first event to show
      // up as a checkbox) — falls back to just what's actually in the table if core is down.
      core.get<{ types?: unknown }>('/event-types').catch(() => ({ types: undefined })),
      db().selectDistinct({ type: schema.events.type }).from(schema.events),
      core
        .get<{ value?: unknown }>('/variables/global/home_feed_visible_types')
        .catch(() => ({ value: undefined })),
      core
        .get<{ value?: unknown }>('/variables/global/home_feed_cleared_at')
        .catch(() => ({ value: undefined })),
    ]);

  const loggedTypes = Array.isArray(loggedTypesResult.types)
    ? (loggedTypesResult.types as string[])
    : [];
  const allEventTypes = Array.from(
    new Set([...loggedTypes, ...distinctTypeRows.map((r) => r.type)]),
  ).sort();

  // Unset (never saved) means "show everything" — an empty array (every checkbox unchecked and
  // saved) is a real, distinct choice meaning "show nothing," not the same as unset. See
  // home-feed-actions.ts's updateHomeFeedFilter for the write side.
  const visibleTypes = Array.isArray(visibleTypesResult.value)
    ? (visibleTypesResult.value as string[])
    : null;
  // "Clear feed" just moves this cutoff forward — it never deletes an events row. Set back to
  // null by unclearHomeFeed to show history again.
  const clearedAt = typeof clearedAtResult.value === 'string' ? clearedAtResult.value : null;

  const conditions = [
    visibleTypes ? inArray(schema.events.type, visibleTypes) : undefined,
    clearedAt ? gt(schema.events.createdAt, new Date(clearedAt)) : undefined,
    notRemoved({
      platform: schema.events.platform,
      userId: schema.events.sourceUserId,
      username: schema.events.sourceUsername,
    }),
  ].filter((c): c is NonNullable<typeof c> => c !== undefined);

  const recentEvents =
    visibleTypes && visibleTypes.length === 0
      ? []
      : await db()
          .select()
          .from(schema.events)
          .where(conditions.length > 0 ? and(...conditions) : undefined)
          .orderBy(desc(schema.events.createdAt))
          .limit(RECENT_EVENTS_LIMIT);

  return {
    allEventTypes,
    visibleTypes,
    clearedAt,
    recentEvents: recentEvents.map((e) => ({
      id: e.id,
      type: e.type,
      platform: e.platform,
      sourceUserId: e.sourceUserId,
      sourceUsername: e.sourceUsername,
      data: e.data,
      createdAt: e.createdAt.toISOString(),
    })),
  };
}
