import { expect, it } from 'vitest';
import { connectedPlatforms } from './platform-count';

it('counts streamer accounts that are signed in, and TikTok by its username', () => {
  const account = (platform: string, role: string, connectedAt: Date | null, username = 'ann') => ({
    platform,
    role,
    connectedAt,
    username,
  });
  expect(
    connectedPlatforms([
      account('twitch', 'streamer', new Date()),
      account('twitch', 'bot', new Date()),
      account('youtube', 'streamer', null),
      account('tiktok', 'streamer', null),
    ]),
  ).toBe(2);
});
