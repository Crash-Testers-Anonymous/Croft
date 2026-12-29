/**
 * "Remove from everything": takes a spammer off whatever Croft shows, says or keeps a place for,
 * and off what they send later. It bans nobody on the platform. Undone from the hidden viewers.
 */
import { gameQueueEntries, raffleEntries, raffles } from '@streamtool/db';
import type { Platform, StreamEvent } from '@streamtool/shared';
import { and, eq, inArray } from 'drizzle-orm';
import { handleChatFeatureEvent } from './chat-features.js';
import type { ExecutorDeps } from './executor.js';
import { pushOverlay } from './games/screen.js';
import { pushQueueToOverlay } from './plugins/builtin/queue.js';
import { publishCommand } from './redis.js';
import * as repo from './repo.js';

export interface RemovedViewer {
  platform: string;
  /** Empty for a tip service that only knows a name. */
  userId: string;
  username: string;
}

export async function removeViewer(
  { db, publisher }: Pick<ExecutorDeps, 'db' | 'publisher'>,
  viewer: RemovedViewer,
): Promise<void> {
  const { platform, userId, username } = viewer;
  // First, so that nothing they send meanwhile gets through.
  await repo.hideByHand(db, viewer);
  const theirs = (table: typeof gameQueueEntries | typeof raffleEntries) =>
    and(
      eq(table.platform, platform),
      userId ? eq(table.userId, userId) : eq(table.username, username),
    );
  const left = await db.delete(gameQueueEntries).where(theirs(gameQueueEntries)).returning();
  if (left.length > 0) await pushQueueToOverlay({ db, publisher });
  await db
    .delete(raffleEntries)
    .where(
      and(
        theirs(raffleEntries),
        inArray(
          raffleEntries.raffleId,
          db.select({ id: raffles.id }).from(raffles).where(eq(raffles.status, 'open')),
        ),
      ),
    );
  if (userId) {
    // Highlight, questions and stored chat lines go the way they do after a ban.
    const ban: StreamEvent = {
      id: `viewer-remove:${platform}:${userId}`,
      timestamp: new Date().toISOString(),
      platform: platform as Platform,
      type: 'ban',
      source: { userId, username, displayName: username },
      data: {},
    };
    await handleChatFeatureEvent(db, publisher, ban);
    await pushOverlay(publisher, 'avatars', 'avatar.remove', { id: `${platform}:${userId}` });
  }
  for (const target of ['overlays', 'tts']) {
    await publishCommand(publisher, { target, type: 'viewer.remove', payload: { ...viewer } });
  }
}

/** Shows a hidden viewer again. What was deleted stays deleted. */
export async function restoreViewer(
  { db, publisher }: Pick<ExecutorDeps, 'db' | 'publisher'>,
  blockId: number,
): Promise<boolean> {
  const block = await repo.removeBlock(db, blockId);
  if (!block) return false;
  if (block.source === 'manual') {
    await publishCommand(publisher, {
      target: 'overlays',
      type: 'viewer.restore',
      payload: { platform: block.platform, userId: block.viewer, username: block.name },
    });
  }
  return true;
}
