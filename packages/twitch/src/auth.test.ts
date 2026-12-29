/**
 * Regression: the bot shares the streamer's Twitch app, so its row has no client id/secret of its
 * own. buildAuth treated such a row as "not connected" and chatted as the streamer instead.
 */
import type { Database } from '@streamtool/db';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@streamtool/shared', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@streamtool/shared')>()),
  decryptSecret: (v: string) => v,
}));

import { buildAuth } from './auth.js';

type Row = Record<string, unknown>;

const streamer: Row = {
  oauthClientId: 'cid',
  oauthClientSecret: 'secret',
  accessToken: 'at-s',
  refreshToken: 'rt-s',
  externalUserId: '1',
  username: 'streamer',
  grantedScopes: null,
  connectedAt: new Date(1),
};
const bot: Row = {
  ...streamer,
  oauthClientId: null,
  oauthClientSecret: null,
  accessToken: 'at-b',
  refreshToken: 'rt-b',
  externalUserId: '2',
  username: 'my_bot',
};

/** buildAuth reads the streamer row first, then the bot row. */
function fakeDb(...results: (Row | undefined)[]): Database {
  const chain = {
    from: () => chain,
    where: () => chain,
    limit: async () => {
      const row = results.shift();
      return row ? [row] : [];
    },
  };
  return { select: () => chain } as unknown as Database;
}

describe('buildAuth', () => {
  it('uses a bot account that has no app credentials of its own', async () => {
    const auth = await buildAuth(fakeDb(streamer, bot));
    expect(auth?.botUserId).toBe('2');
    expect(auth?.authProvider.hasUser('2')).toBe(true);
  });

  it('is not connected when the streamer row has no app credentials', async () => {
    const noApp = { ...streamer, oauthClientId: null, oauthClientSecret: null };
    expect(await buildAuth(fakeDb(noApp, bot))).toBeNull();
  });

  it('falls back to the streamer when the bot is disconnected', async () => {
    const auth = await buildAuth(fakeDb(streamer, { ...bot, accessToken: null }));
    expect(auth?.botUserId).toBeNull();
  });
});
