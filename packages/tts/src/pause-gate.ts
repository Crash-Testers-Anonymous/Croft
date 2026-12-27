/**
 * The panic button's mute (STREAM-26): while the global 'tts_paused' variable is true, nothing is
 * spoken or played. The command makes it immediate; the poll covers a restart.
 */
import { type Database, variables } from '@streamtool/db';
import { createLogger } from '@streamtool/shared';
import { and, desc, eq, isNull } from 'drizzle-orm';
import type { PlaybackQueue } from './queue.js';

const log = createLogger('tts');
const REFRESH_INTERVAL_MS = 3_000;

let paused = false;

export function isTtsPaused(): boolean {
  return paused;
}

/** Pausing also throws away what is waiting and cuts off what is playing. */
export function setTtsPaused(next: boolean, queue: PlaybackQueue): void {
  const starting = next && !paused;
  paused = next;
  if (!starting) return;
  for (const item of queue.getState().pending) queue.remove(item.id);
  queue.skip();
}

export function startPauseGatePolling(db: Database, queue: PlaybackQueue): NodeJS.Timeout {
  const refresh = async () => {
    try {
      const [row] = await db
        .select()
        .from(variables)
        .where(
          and(
            eq(variables.scope, 'global'),
            eq(variables.key, 'tts_paused'),
            isNull(variables.userId),
          ),
        )
        .orderBy(desc(variables.updatedAt))
        .limit(1);
      setTtsPaused(row?.value === true, queue);
    } catch (err) {
      log.error('pause-gate: failed to read tts_paused, keeping the last value', { error: err });
    }
  };
  void refresh();
  return setInterval(refresh, REFRESH_INTERVAL_MS);
}
