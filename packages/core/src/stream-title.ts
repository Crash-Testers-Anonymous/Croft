/**
 * One title for every platform (STREAM-20). Each platform gets its own stream_title_results row:
 * the owning connector fills in what happened, so the dashboard never has to guess.
 */
import { randomUUID } from 'node:crypto';
import { type Database, platformAccounts, schema } from '@streamtool/db';
import { and, eq, lt } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import { publishCommand } from './redis.js';

const { streamTitleResults, integrations } = schema;

export const TIKTOK_UNSUPPORTED =
  'TikTok has no official API to set a LIVE title. Set it in the TikTok app or LIVE Studio.';
const KEEP_RESULTS_MS = 30 * 24 * 60 * 60 * 1000;
const API_PLATFORMS = ['twitch', 'youtube', 'kick'];

export interface TitleRequest {
  title: string;
  /** The game (category) for Twitch, by name. Unset: Twitch keeps the one it has. */
  game?: string;
  /** A title of its own for the vertical YouTube broadcast, for this push only. */
  verticalTitle?: string;
  /** Create a scheduled YouTube broadcast when there is none. Unset: the saved setting. */
  createIfNone?: boolean;
  createVertical?: boolean;
  /** When a new broadcast should start (ISO date). Unset: now. */
  startAt?: string;
  privacy?: 'public' | 'unlisted' | 'private';
  /** An existing YouTube broadcast picked in the form. */
  broadcastId?: string;
}

export interface TitlePush {
  batchId: string;
  /** Platforms that were asked to change the title. */
  updated: string[];
  unsupported: string[];
}

/** The YouTube choices saved on the dashboard's Stream page. All off until set. */
async function youtubeOptions(db: Database, request: TitleRequest) {
  const [row] = await db
    .select()
    .from(integrations)
    .where(eq(integrations.name, 'dashboard-settings'));
  const c = row?.config ?? {};
  const privacy = request.privacy ?? c.youtubePrivacy;
  return {
    createIfNone: request.createIfNone ?? c.youtubeCreateIfNone === true,
    createVertical: request.createVertical ?? c.youtubeCreateVertical === true,
    startAt: request.startAt,
    verticalTitle: request.verticalTitle,
    broadcastId: request.broadcastId,
    privacy: privacy === 'unlisted' || privacy === 'private' ? privacy : 'public',
    madeForKids: c.youtubeMadeForKids === true,
    streamId: typeof c.youtubeStreamId === 'string' ? c.youtubeStreamId : undefined,
    verticalStreamId:
      typeof c.youtubeVerticalStreamId === 'string' ? c.youtubeVerticalStreamId : undefined,
  };
}

async function connectedPlatforms(db: Database): Promise<string[]> {
  const rows = await db
    .select()
    .from(platformAccounts)
    .where(and(eq(platformAccounts.role, 'streamer'), eq(platformAccounts.enabled, true)));
  return rows
    .filter((a) => (a.platform === 'tiktok' ? a.username : a.connectedAt))
    .map((a) => a.platform);
}

/** null when no platform that can be changed is connected. */
export async function pushStreamTitle(
  deps: { db: Database; publisher: Redis },
  request: TitleRequest,
): Promise<TitlePush | null> {
  const connected = await connectedPlatforms(deps.db);
  const updated = API_PLATFORMS.filter((p) => connected.includes(p));
  if (updated.length === 0) return null;
  const unsupported = connected.includes('tiktok') ? ['tiktok'] : [];
  const batchId = randomUUID();
  const youtube = updated.includes('youtube') ? await youtubeOptions(deps.db, request) : null;

  await deps.db
    .delete(streamTitleResults)
    .where(lt(streamTitleResults.createdAt, new Date(Date.now() - KEEP_RESULTS_MS)));
  await deps.db.insert(streamTitleResults).values([
    ...updated.map((platform) => ({
      batchId,
      platform,
      title: request.title,
      status: 'pending',
    })),
    ...unsupported.map((platform) => ({
      batchId,
      platform,
      title: request.title,
      status: 'unsupported',
      detail: TIKTOK_UNSUPPORTED,
    })),
  ]);
  await Promise.all(
    updated.map((platform) =>
      publishCommand(deps.publisher, {
        target: platform,
        type: 'stream.update_info',
        payload: {
          title: request.title,
          batchId,
          ...(platform === 'youtube' ? { youtube } : {}),
          ...(platform === 'twitch' && request.game ? { game: request.game } : {}),
        },
      }),
    ),
  );
  return { batchId, updated, unsupported };
}

/** Asks the YouTube service for the current broadcasts and stream keys (shown on the Stream page).
 * Stored as a result row with an empty title, which is not a title change. */
export async function refreshYoutube(deps: { db: Database; publisher: Redis }): Promise<boolean> {
  if (!(await connectedPlatforms(deps.db)).includes('youtube')) return false;
  const batchId = randomUUID();
  await deps.db
    .insert(streamTitleResults)
    .values({ batchId, platform: 'youtube', title: '', status: 'pending' });
  await publishCommand(deps.publisher, {
    target: 'youtube',
    type: 'youtube.broadcasts',
    payload: { batchId },
  });
  return true;
}
