/**
 * Remembers who was seen (for display names and the walk-on picker) and, on YouTube and Kick,
 * counts a viewer as watching for a while after they chat: neither has a viewer list.
 */
import { type Database, rememberViewers, viewerBotFilter } from '@streamtool/db';
import type { StreamEvent } from '@streamtool/shared';
import * as repo from '../repo.js';
import { getBroadcastPair } from './broadcasts.js';

const SEEN_TYPES = new Set(['chat.message', 'chat.command', 'viewer.join', 'redeem', 'gift']);
const CHAT_ONLY = new Set(['youtube', 'kick']);
/** One write per viewer per this long, not one per message. */
const WRITE_EVERY_MS = 60_000;

const written = new Map<string, { name: string; at: number }>();

export function resetSeenViewers(): void {
  written.clear();
}

/** True when the event is a bot's or our own, so no presence should be recorded for it. */
export async function trackSeenViewer(
  db: Database,
  event: StreamEvent,
  now = Date.now(),
): Promise<boolean> {
  const { platform, type } = event;
  const { userId, username } = event.source;
  if (platform === 'internal' || !SEEN_TYPES.has(type) || !userId) return false;
  if ((event.data as { fromSelf?: unknown }).fromSelf) return true;
  const displayName = event.source.displayName || username;
  const key = `${platform}:${userId}`;
  const last = written.get(key);
  if (last && last.name === displayName && now - last.at < WRITE_EVERY_MS) return false;
  if ((await viewerBotFilter(db, platform))(userId, username)) return true;
  if (written.size > 20_000) written.clear();
  written.set(key, { name: displayName, at: now });
  try {
    await rememberViewers(db, [{ platform, userId, username, displayName }]);
  } catch (err) {
    written.delete(key); // not written after all
    throw err;
  }
  // Kick chat carries on between streams, so only count while something is live.
  if (CHAT_ONLY.has(platform) && (await getBroadcastPair(db, new Date(now))).current) {
    await repo.upsertActiveViewer(db, platform, userId, username);
  }
  return false;
}
