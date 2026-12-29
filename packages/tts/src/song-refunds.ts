import type { Redis } from 'ioredis';
import { publishCommand } from './redis.js';
import { isRemoved } from './removed-viewers.js';

/** Tells viewers in chat that the points of a song that could not be played are back. Somebody
 * removed from everything gets the points, but no message. */
export async function tellRefunds(
  publisher: Redis,
  refunds: { platform: string; userId: string; username: string; cost: number }[],
): Promise<void> {
  const totals = new Map<string, { platform: string; username: string; cost: number }>();
  for (const refund of refunds) {
    if (isRemoved(refund)) continue;
    const { platform, username, cost } = refund;
    const key = `${platform}:${username}`;
    totals.set(key, { platform, username, cost: cost + (totals.get(key)?.cost ?? 0) });
  }
  for (const { platform, username, cost } of totals.values()) {
    await publishCommand(publisher, {
      target: platform, // the connector of a platform has its name
      type: 'chat.send',
      payload: { message: `@${username} your song could not be played, ${cost} points are back.` },
    });
  }
}
