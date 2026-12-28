/**
 * Go-live posts (STREAM-34): one post per network per broadcast, however many platforms go live.
 * Everything is in Postgres (go_live_platforms, go_live_posts), so a restart continues where it
 * was. stream.online opens a broadcast; tick() posts when due and ends it once every platform has
 * been offline for a while (a dropped connection does not end it).
 */
import { randomUUID } from 'node:crypto';
import { type Database, SESSION_STALE_MS, schema } from '@streamtool/db';
import { createLogger, type StreamEvent } from '@streamtool/shared';
import { and, desc, eq, gte, isNull, lte, ne, or } from 'drizzle-orm';
import { decryptFields, getIntegrationRow } from '../config.js';
import { NETWORK_CLIENTS, NETWORKS, type NetworkConfig, type NetworkName } from './networks.js';
import {
  DEFAULT_END_TEMPLATE,
  DEFAULT_LIVE_TEMPLATE,
  fitPost,
  neutraliseMentions,
  type PostVars,
} from './post-text.js';

const log = createLogger('integrations').child({ module: 'golive' });

const { goLivePlatforms, goLivePosts } = schema;
type PostRow = typeof goLivePosts.$inferSelect;

export const SECRET_FIELDS: Record<NetworkName, string[]> = {
  bluesky: ['appPassword'],
  mastodon: ['accessToken'],
};

/** Time for the other platforms to come online and report their title. */
const DEFAULT_POST_DELAY_S = 60;
const DEFAULT_END_DELAY_MIN = 10;
const MAX_ATTEMPTS = 5;
/** For a platform with no heartbeat: a missed stream.offline stops counting after this long. */
const STALE_MS = 24 * 60 * 60 * 1000;
/** A heartbeat this long after a session opened shows the connector really sends them. */
const FIRST_HEARTBEAT_MS = 60_000;
/** An online event this old (replayed after an outage) no longer announces anything. */
const MAX_EVENT_AGE_MS = 60 * 60 * 1000;
/** Which platform's link and title win when several are live. */
const PLATFORM_ORDER = ['twitch', 'youtube', 'kick', 'tiktok'];
const PLATFORM_LABELS: Record<string, string> = {
  twitch: 'Twitch',
  youtube: 'YouTube',
  kick: 'Kick',
  tiktok: 'TikTok',
};

export async function networkConfig(
  db: Database,
  network: NetworkName,
): Promise<NetworkConfig | null> {
  const row = await getIntegrationRow(db, network);
  if (!row?.enabled) return null;
  const config = decryptFields(row.config, SECRET_FIELDS[network]);
  return NETWORK_CLIENTS[network].isConfigured(config) ? config : null;
}

function num(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : fallback;
}

/**
 * Every platform's state, with when it was last seen live. The connectors refresh
 * stream_sessions.last_seen_at while live (see db/stream-heartbeat.ts), so a stream of any length
 * stays live, and one whose offline event was missed goes stale.
 */
async function platformStates(db: Database, now: Date) {
  const rows = await db.select().from(goLivePlatforms);
  const sessions = schema.streamSessions;
  return Promise.all(
    rows.map(async (row) => {
      // This stream's session, not a newer one opened by the next stream's online event.
      const [session] = row.onlineAt
        ? await db
            .select()
            .from(sessions)
            .where(
              and(
                eq(sessions.platform, row.platform),
                lte(sessions.startedAt, new Date(row.onlineAt.getTime() + 10 * 60_000)),
              ),
            )
            .orderBy(desc(sessions.startedAt))
            .limit(1)
        : [];
      const beating =
        !!session &&
        session.lastSeenAt.getTime() - session.startedAt.getTime() > FIRST_HEARTBEAT_MS;
      const seenAt = !row.live
        ? row.updatedAt
        : beating
          ? new Date(Math.max(session.lastSeenAt.getTime(), row.updatedAt.getTime()))
          : (row.onlineAt ?? row.updatedAt);
      const limit = beating ? SESSION_STALE_MS : STALE_MS;
      return { ...row, seenAt, isLive: row.live && now.getTime() - seenAt.getTime() < limit };
    }),
  );
}

async function livePlatforms(db: Database, now: Date) {
  return (await platformStates(db, now))
    .filter((r) => r.isLive)
    .sort((a, b) => rank(a.platform) - rank(b.platform));
}

const rank = (platform: string) => {
  const i = PLATFORM_ORDER.indexOf(platform);
  return i === -1 ? PLATFORM_ORDER.length : i;
};

const text = (v: unknown): string | undefined =>
  typeof v === 'string' && v.trim() ? v.trim() : undefined;

export async function handleStreamEvent(
  db: Database,
  event: StreamEvent,
  now = new Date(),
  /** Newer events may have been handled before this one. */
  late = false,
): Promise<void> {
  if (!['stream.online', 'stream.offline', 'stream.category_change'].includes(event.type)) return;
  // All or nothing: a platform saved as live without its planned posts would look announced to the
  // next try.
  await db.transaction((tx) => saveStreamEvent(tx as unknown as Database, event, now, late));
}

async function saveStreamEvent(
  db: Database,
  event: StreamEvent,
  now: Date,
  late: boolean,
): Promise<void> {
  const at = new Date(Math.min(now.getTime(), Date.parse(event.timestamp) || now.getTime()));
  const platform = event.platform;
  const reported = {
    title: text(event.data.title),
    category: text(event.data.categoryName),
    url: text(event.data.url),
  };

  if (event.type === 'stream.online') {
    const states = await platformStates(db, now);
    const previous = states.find((r) => r.platform === platform);
    // A retried event that the platform's offline has already overtaken.
    if (previous && !previous.live && previous.updatedAt.getTime() > Date.parse(event.timestamp)) {
      return;
    }
    const parsed = Date.parse(String(event.data.startedAt ?? ''));
    const startedAt = Number.isFinite(parsed) ? new Date(parsed) : undefined;
    // A clearly later start time means the offline in between was missed.
    const newStream =
      !!startedAt &&
      !!previous?.startedAt &&
      startedAt.getTime() - previous.startedAt.getTime() > SESSION_STALE_MS;
    const others = states.filter((r) => !(newStream && r.platform === platform));
    const wasLive = others.some((r) => r.isLive);
    const lastSeen = Math.max(0, ...others.map((r) => r.seenAt.getTime()));
    const values = {
      platform,
      live: true,
      onlineAt: at,
      updatedAt: now,
      startedAt: startedAt ?? null,
      ...reported,
    };
    await db
      .insert(goLivePlatforms)
      .values(values)
      .onConflictDoUpdate({
        target: goLivePlatforms.platform,
        // A repeated "online" (connector restart) keeps what was reported before.
        set: {
          live: true,
          onlineAt: at,
          updatedAt: now,
          ...defined({ ...reported, startedAt }),
        },
      });
    const age = now.getTime() - Date.parse(event.timestamp);
    if (!wasLive && !(age > MAX_EVENT_AGE_MS)) {
      await openBroadcast(db, now, startedAt, lastSeen);
    }
    return;
  }

  if (event.type === 'stream.offline') {
    await db
      .update(goLivePlatforms)
      .set({ live: false, updatedAt: now })
      // A late one does not end the stream that began after it.
      .where(
        and(
          eq(goLivePlatforms.platform, platform),
          late
            ? or(isNull(goLivePlatforms.onlineAt), lte(goLivePlatforms.onlineAt, at))
            : undefined,
        ),
      );
    return;
  }

  // Title/category change while offline is kept too: it is what the next stream starts with.
  await db
    .insert(goLivePlatforms)
    .values({ platform, updatedAt: now, ...reported })
    .onConflictDoUpdate({
      target: goLivePlatforms.platform,
      set: { updatedAt: now, ...defined(reported) },
      ...(late ? { setWhere: lte(goLivePlatforms.updatedAt, at) } : {}),
    });
}

function defined<T extends Record<string, unknown>>(obj: T): Partial<T> {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined)) as Partial<T>;
}

/** Plans one post per enabled network, unless this stream is already planned or posted. */
async function openBroadcast(
  db: Database,
  now: Date,
  startedAt: Date | undefined,
  lastSeen: number,
): Promise<void> {
  // A post made since the stream began is this stream's post: a connector coming back after a
  // long outage must not announce it twice.
  if (startedAt) {
    const [posted] = await db
      .select({ id: goLivePosts.id })
      .from(goLivePosts)
      .where(
        and(
          gte(goLivePosts.createdAt, new Date(startedAt.getTime() - 60_000)),
          ne(goLivePosts.status, 'cancelled'),
        ),
      )
      .limit(1);
    if (posted) return;
  }
  const open = await db.select().from(goLivePosts).where(isNull(goLivePosts.closedAt));
  if (open.length > 0) {
    // Seen moments ago: the same broadcast coming back.
    if (now.getTime() - lastSeen < DEFAULT_END_DELAY_MIN * 60_000) return;
    for (const row of open) {
      const config = await networkConfig(db, row.network as NetworkName);
      const waitMs = num(config?.endDelayMinutes, DEFAULT_END_DELAY_MIN) * 60_000;
      if (row.offlineSince && now.getTime() - row.offlineSince.getTime() < waitMs) return;
    }
    await db.update(goLivePosts).set({ closedAt: now }).where(isNull(goLivePosts.closedAt));
  }
  const broadcastId = randomUUID();
  for (const network of NETWORKS) {
    const config = await networkConfig(db, network);
    if (!config) continue;
    const delayMs = num(config.delaySeconds, DEFAULT_POST_DELAY_S) * 1000;
    await db
      .insert(goLivePosts)
      .values({
        broadcastId,
        network,
        status: 'pending',
        dueAt: new Date(now.getTime() + delayMs),
        recordKey: NETWORK_CLIENTS[network].newRecordKey(broadcastId),
        createdAt: now,
      })
      .onConflictDoNothing();
  }
}

export async function postVars(db: Database, config: NetworkConfig, now: Date): Promise<PostVars> {
  let live = await livePlatforms(db, now);
  // After the stream there is nobody live: use what the platforms last reported.
  if (live.length === 0) {
    live = (await platformStates(db, now)).sort((x, y) => rank(x.platform) - rank(y.platform));
  }
  const [pushed] = await db
    .select()
    .from(schema.streamTitleResults)
    .where(ne(schema.streamTitleResults.title, ''))
    .orderBy(desc(schema.streamTitleResults.id))
    .limit(1);
  // The newest of what a platform reported and what was last set from Croft.
  const reported = live.find((r) => r.title);
  const title =
    (pushed && (!reported?.title || pushed.createdAt > reported.updatedAt)
      ? pushed.title
      : reported?.title) ?? 'Streaming now';
  // Titles and game names can come from chat (stream.set_title), so they never mention anyone.
  return {
    title: neutraliseMentions(title),
    game: neutraliseMentions(live.find((r) => r.category)?.category ?? ''),
    link: text(config.link) ?? (await streamLink(db, live)),
    platforms: live.map((r) => PLATFORM_LABELS[r.platform] ?? r.platform).join(', '),
  };
}

async function streamLink(
  db: Database,
  live: { platform: string; url: string | null }[],
): Promise<string> {
  const accounts = await db
    .select()
    .from(schema.platformAccounts)
    .where(eq(schema.platformAccounts.role, 'streamer'));
  for (const row of live) {
    if (row.url) return row.url;
    const account = accounts.find((a) => a.platform === row.platform);
    const name = account?.username?.replace(/^@/, '');
    if (row.platform === 'youtube' && account?.externalUserId?.startsWith('UC')) {
      return `https://www.youtube.com/channel/${account.externalUserId}/live`;
    }
    if (!name) continue;
    const slug = encodeURIComponent(name.toLowerCase());
    if (row.platform === 'twitch') return `https://twitch.tv/${slug}`;
    if (row.platform === 'kick') return `https://kick.com/${slug}`;
    if (row.platform === 'tiktok') return `https://www.tiktok.com/@${slug}/live`;
  }
  return '';
}

async function save(db: Database, id: number, patch: Partial<PostRow>): Promise<void> {
  await db.update(goLivePosts).set(patch).where(eq(goLivePosts.id, id));
}

/** Retry later with growing pauses; false once it is not worth trying again. */
async function retryLater(db: Database, row: PostRow, err: unknown, now: Date): Promise<boolean> {
  const attempts = row.attempts + 1;
  const detail = (err as Error).message.slice(0, 500);
  const retry = !(err as { permanent?: boolean }).permanent && attempts < MAX_ATTEMPTS;
  await save(db, row.id, {
    attempts,
    detail,
    ...(retry ? { dueAt: new Date(now.getTime() + 2 ** attempts * 15_000) } : {}),
  });
  log.warn('go-live post failed', { network: row.network, attempts, retry, error: detail });
  return retry;
}

async function publish(db: Database, row: PostRow, now: Date): Promise<void> {
  const network = row.network as NetworkName;
  const config = await networkConfig(db, network);
  if (!config) {
    await save(db, row.id, { status: 'cancelled', detail: 'Switched off before posting.' });
    return;
  }
  const client = NETWORK_CLIENTS[network];
  const vars = await postVars(db, config, now);
  const body = fitPost(
    text(config.template) ?? DEFAULT_LIVE_TEMPLATE,
    vars,
    client.limit,
    client.length,
  );
  try {
    const remoteId = await client.post(config, body, row.recordKey ?? '');
    await save(db, row.id, {
      status: 'posted',
      remoteId,
      text: body,
      link: vars.link,
      attempts: 0,
      detail: null,
    });
  } catch (err) {
    if (!(await retryLater(db, row, err, now))) await save(db, row.id, { status: 'failed' });
  }
}

/** The stream is over: keep, update or delete the post as configured, then close the broadcast. */
async function finish(
  db: Database,
  row: PostRow,
  config: NetworkConfig | null,
  now: Date,
): Promise<void> {
  if (row.status === 'pending') {
    await save(db, row.id, {
      status: 'cancelled',
      detail: 'The stream ended before the post was due.',
      closedAt: now,
    });
    return;
  }
  if (row.status !== 'posted' || !row.remoteId || !config) {
    await save(db, row.id, { closedAt: now });
    return;
  }
  const network = row.network as NetworkName;
  const client = NETWORK_CLIENTS[network];
  try {
    if (config.deleteOnEnd === true) {
      await client.remove(config, row.remoteId);
      await save(db, row.id, { status: 'ended', detail: 'Post deleted.', closedAt: now });
      return;
    }
    if (config.updateOnEnd === true) {
      const vars = await postVars(db, config, now);
      // Every platform is offline by now: the title and link are the ones that were posted.
      const body = fitPost(
        text(config.endTemplate) ?? DEFAULT_END_TEMPLATE,
        { ...vars, link: row.link ?? vars.link },
        client.limit,
        client.length,
      );
      const remoteId = await client.update(config, row.remoteId, body, row.recordKey ?? '');
      await save(db, row.id, {
        status: 'ended',
        remoteId,
        text: body,
        detail: 'Post updated.',
        closedAt: now,
      });
      return;
    }
    await save(db, row.id, { status: 'ended', detail: 'Post kept.', closedAt: now });
  } catch (err) {
    if (!(await retryLater(db, row, err, now))) await save(db, row.id, { closedAt: now });
  }
}

export async function tick(db: Database, now = new Date()): Promise<void> {
  const open = await db.select().from(goLivePosts).where(isNull(goLivePosts.closedAt));
  if (open.length === 0) return;
  const live = (await livePlatforms(db, now)).length > 0;
  for (const row of open) {
    if (live) {
      if (row.offlineSince) await save(db, row.id, { offlineSince: null });
      if (row.status === 'pending' && row.dueAt <= now) await publish(db, row, now);
      continue;
    }
    if (!row.offlineSince) {
      await save(db, row.id, { offlineSince: now });
      continue;
    }
    const config = await networkConfig(db, row.network as NetworkName);
    const waitMs = num(config?.endDelayMinutes, DEFAULT_END_DELAY_MIN) * 60_000;
    const retrying = row.status === 'posted' && row.attempts > 0 && row.dueAt > now;
    if (now.getTime() - row.offlineSince.getTime() >= waitMs && !retrying) {
      await finish(db, row, config, now);
    }
  }
}
