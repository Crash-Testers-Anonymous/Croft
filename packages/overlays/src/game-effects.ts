/** First state of the game-effects overlay. core keeps the last snapshot in Redis; `now` is renewed
 * here so the overlay can work out the time left whatever the clock of the OBS computer says. */
import type { Redis } from 'ioredis';

const SNAPSHOT_KEY = 'streamtool:game-effects:snapshot'; // written by core's game-effects/engine.ts

export async function getGameEffectsSnapshot(redis: Redis): Promise<Record<string, unknown>> {
  const raw = await redis.get(SNAPSHOT_KEY);
  if (!raw)
    return { now: Date.now(), enabled: false, running: [], next: [], recent: [], totals: [] };
  // Old popups are not shown again when OBS reloads the page.
  return { ...JSON.parse(raw), recent: [], now: Date.now() };
}
