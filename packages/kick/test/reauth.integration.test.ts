/** Kick re-authorisation and live status against real Postgres; Kick's API is a fake fetch. */
import { schema } from '@streamtool/db';
import { decryptSecret, encryptSecret } from '@streamtool/shared';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { startTestDatabase, type TestDatabase } from '../../db/test/testcontainer.js';
import { loadKickAccounts, refreshAccessToken } from '../src/auth.js';
import { heartbeat, kickSessionKey } from '../src/connector.js';

process.env.SECRETS_KEY = Buffer.alloc(32, 7).toString('base64');
const rows = schema.platformAccounts;

describe('kick accounts (real Postgres)', () => {
  let testDb: TestDatabase;

  beforeAll(async () => {
    testDb = await startTestDatabase();
  }, 120_000);
  afterAll(async () => {
    await testDb.stop();
  });
  beforeEach(async () => {
    await testDb.reset();
    await testDb.db.insert(rows).values({
      platform: 'kick',
      role: 'streamer',
      oauthClientId: encryptSecret('id'),
      oauthClientSecret: encryptSecret('secret'),
      accessToken: encryptSecret('a1'),
      refreshToken: encryptSecret('r1'),
      externalUserId: '1',
      connectedAt: new Date('2026-01-01T00:00:00.123Z'),
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  const load = async () =>
    (await loadKickAccounts(testDb.db))[0] as never as Parameters<typeof kickSessionKey>[0];
  const stored = async () => {
    const [row] = await testDb.db.select().from(rows).where(eq(rows.platform, 'kick'));
    return decryptSecret(row?.accessToken ?? '');
  };
  const tokens = () =>
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({ access_token: 'a2', refresh_token: 'r2' })),
    );

  it('gets a new session key when authorised again', async () => {
    const before = kickSessionKey(await load(), null);
    await testDb.db.update(rows).set({ connectedAt: new Date() });
    expect(kickSessionKey(await load(), null)).not.toBe(before);
  });

  it('stores a refreshed token, but never over a newer authorisation', async () => {
    tokens();
    const account = await load();
    await refreshAccessToken(testDb.db, account);
    expect(await stored()).toBe('a2');

    await testDb.db
      .update(rows)
      .set({ accessToken: encryptSecret('new'), connectedAt: new Date() });
    await refreshAccessToken(testDb.db, account);
    expect(await stored()).toBe('new');
  });

  it('refreshes the live session only while GET /channels says live', async () => {
    const old = new Date(Date.now() - 60 * 60_000);
    await testDb.db
      .insert(schema.streamSessions)
      .values({ platform: 'kick', startedAt: old, lastSeenAt: old });
    const seen = async () =>
      (await testDb.db.select().from(schema.streamSessions))[0]?.lastSeenAt.getTime() ?? 0;
    // Shape of GET /public/v1/channels in Kick's OpenAPI document.
    const channels = (is_live: boolean) =>
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => Response.json({ data: [{ stream: { is_live } }], message: 'OK' })),
      );

    channels(false);
    await heartbeat(testDb.db, await load());
    expect(await seen()).toBe(old.getTime());
    channels(true);
    await heartbeat(testDb.db, await load());
    expect(await seen()).toBeGreaterThan(old.getTime());
  });
});
