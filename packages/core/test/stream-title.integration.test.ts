/** One title for every platform (STREAM-20): who is asked, and what is recorded. */
import { schema } from '@streamtool/db';
import type { Redis } from 'ioredis';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { startTestDatabase, type TestDatabase } from '../../db/test/testcontainer.js';
import { pushStreamTitle } from '../src/stream-title.js';

describe('pushStreamTitle (real Postgres)', () => {
  let testDb: TestDatabase;
  const publish = vi.fn();
  const publisher = { publish } as unknown as Redis;

  beforeAll(async () => {
    testDb = await startTestDatabase();
  }, 120_000);
  afterAll(async () => {
    await testDb.stop();
  });
  beforeEach(async () => {
    await testDb.reset();
    publish.mockReset();
  });

  const account = (platform: string, extra: Record<string, unknown> = {}) =>
    testDb.db
      .insert(schema.platformAccounts)
      .values({ platform, role: 'streamer', connectedAt: new Date(), ...extra });
  const sent = () => publish.mock.calls.map(([, m]) => JSON.parse(m));
  const push = (request: Parameters<typeof pushStreamTitle>[1]) =>
    pushStreamTitle({ db: testDb.db, publisher }, request);

  it('asks every connected platform and marks TikTok as not possible', async () => {
    await account('twitch');
    await account('youtube');
    await account('kick', { enabled: false });
    await account('tiktok', { connectedAt: null, username: 'me' });

    const result = await push({ title: 'Hi' });

    expect(result).toMatchObject({ updated: ['twitch', 'youtube'], unsupported: ['tiktok'] });
    expect(sent().map((c) => c.target)).toEqual(['twitch', 'youtube']);
    const rows = await testDb.db.select().from(schema.streamTitleResults);
    expect(rows.map((r) => [r.platform, r.status]).sort()).toEqual([
      ['tiktok', 'unsupported'],
      ['twitch', 'pending'],
      ['youtube', 'pending'],
    ]);
  });

  it('creates no YouTube broadcast until the setting or the request says so', async () => {
    await account('youtube');
    await push({ title: 'Hi' });
    expect(sent()[0].payload.youtube).toMatchObject({ createIfNone: false, privacy: 'public' });

    await testDb.db.insert(schema.integrations).values({
      name: 'dashboard-settings',
      enabled: true,
      config: { youtubeCreateIfNone: true, youtubePrivacy: 'unlisted', youtubeStreamId: 's1' },
    });
    await push({ title: 'Hi' });
    expect(sent()[1].payload.youtube).toMatchObject({
      createIfNone: true,
      privacy: 'unlisted',
      streamId: 's1',
    });
    await push({ title: 'Hi', createIfNone: false });
    expect(sent()[2].payload.youtube.createIfNone).toBe(false);
  });

  it('sends the own vertical title to YouTube alone, and does not keep it', async () => {
    await account('twitch');
    await account('youtube');
    await push({ title: 'Hi', verticalTitle: 'Tall' });
    const [twitch, youtube] = sent();
    expect(twitch.payload).toEqual({ title: 'Hi', batchId: twitch.payload.batchId });
    expect(youtube.payload).toMatchObject({ title: 'Hi', youtube: { verticalTitle: 'Tall' } });
    await push({ title: 'Hi' });
    expect(sent()[3].payload.youtube.verticalTitle).toBeUndefined();
    expect(await testDb.db.select().from(schema.integrations)).toEqual([]);
  });

  it('answers null when nothing can be changed', async () => {
    await account('tiktok', { username: 'me' });
    expect(await push({ title: 'Hi' })).toBeNull();
    expect(publish).not.toHaveBeenCalled();
  });
});
