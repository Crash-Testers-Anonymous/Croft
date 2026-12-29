import type { Redis } from 'ioredis';
import { expect, it, vi } from 'vitest';
import { markRemoved } from './removed-viewers.js';
import { tellRefunds } from './song-refunds.js';

it('tells each viewer once, on their own platform, with the sum, but nobody who was removed', async () => {
  markRemoved({ platform: 'twitch', userId: 'spam-id' });
  const publish = vi.fn(async (_channel: string, _message: string) => 1);
  await tellRefunds({ publish } as unknown as Redis, [
    { platform: 'twitch', userId: 'spam-id', username: 'spammer', cost: 9 },
    { platform: 'twitch', userId: 'a', username: 'ann', cost: 50 },
    { platform: 'kick', userId: 'b', username: 'bob', cost: 5 },
    { platform: 'twitch', userId: 'a', username: 'ann', cost: 20 },
  ]);
  const sent = publish.mock.calls.map((c) => JSON.parse(c[1]));
  expect(sent.map((c) => [c.target, c.payload.message])).toEqual([
    ['twitch', '@ann your song could not be played, 70 points are back.'],
    ['kick', '@bob your song could not be played, 5 points are back.'],
  ]);
});
