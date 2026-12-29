import type { Redis } from 'ioredis';
import { publishCommand } from './redis.js';

/** Tells viewers in chat that the points of a song that could not be played are back. */
export async function tellRefunds(
  publisher: Redis,
  refunds: { platform: string; username: string; cost: number }[],
): Promise<void> {
  const totals = new Map<string, { platform: string; username: string; cost: number }>();
  for (const { platform, username, cost } of refunds) {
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
