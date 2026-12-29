/**
 * Viewers taken off everything on the dashboard: nothing of theirs is spoken or played. The command
 * makes it immediate; the poll covers a restart and the undo.
 */
import { type Database, screenBlocks } from '@streamtool/db';
import { createLogger } from '@streamtool/shared';
import { eq } from 'drizzle-orm';

const log = createLogger('tts');
const REFRESH_INTERVAL_MS = 3_000;

let removed = new Set<string>();
const keyOf = (platform: unknown, viewer: unknown) => `${platform}:${String(viewer).toLowerCase()}`;

/** Chat speech carries the viewer itself; what an action or a song request asked for carries them
 * in `from`, since `userId` there would pick the viewer's own voice. */
export function viewerOf(payload: Record<string, unknown>): Record<string, unknown> {
  return (payload.from ?? payload) as Record<string, unknown>;
}

export function isRemoved(payload: Record<string, unknown>): boolean {
  const { platform, userId, username } = viewerOf(payload);
  return [userId, username].some((v) => Boolean(v) && removed.has(keyOf(platform, v)));
}

export function markRemoved(viewer: Record<string, unknown>): void {
  removed.add(keyOf(viewer.platform, viewer.userId || viewer.username));
}

/** Resolves once they have been read, so that nothing at startup misses one. */
export async function startRemovedViewersPolling(db: Database): Promise<NodeJS.Timeout> {
  const refresh = async () => {
    try {
      const rows = await db.select().from(screenBlocks).where(eq(screenBlocks.source, 'manual'));
      removed = new Set(rows.map((r) => keyOf(r.platform, r.viewer)));
    } catch (err) {
      log.error('failed to read the removed viewers, keeping the last ones', { error: err });
    }
  };
  await refresh();
  return setInterval(refresh, REFRESH_INTERVAL_MS);
}
