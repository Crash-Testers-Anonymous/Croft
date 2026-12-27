/** Go-live posting (STREAM-34) against real Postgres; the networks are mocked. */
import { schema } from '@streamtool/db';
import type { StreamEvent } from '@streamtool/shared';
import { encryptSecret } from '@streamtool/shared/crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { startTestDatabase, type TestDatabase } from '../../db/test/testcontainer.js';

const fetchMock = vi.fn();
vi.mock('@streamtool/shared/net-guard', () => ({
  guardedFetch: (...args: unknown[]) => fetchMock(...args),
}));

const { handleStreamEvent, tick } = await import('../src/social/golive.js');
const { livestreamStatus } = await import('../../kick/src/normalize.js');

process.env.SECRETS_KEY = Buffer.alloc(32, 7).toString('base64');

const T0 = new Date('2026-03-01T18:00:00Z');
const at = (seconds: number) => new Date(T0.getTime() + seconds * 1000);

function event(
  platform: string,
  type: string,
  when: Date,
  data: Record<string, unknown> = {},
): StreamEvent {
  return {
    id: `${platform}-${type}-${when.getTime()}`,
    timestamp: when.toISOString(),
    platform,
    type,
    source: { userId: 'u', username: 'u', displayName: 'u' },
    data,
  } as StreamEvent;
}

describe('go-live posts (real Postgres)', () => {
  let testDb: TestDatabase;

  beforeAll(async () => {
    testDb = await startTestDatabase();
  }, 120_000);
  afterAll(async () => {
    await testDb.stop();
  });
  beforeEach(async () => {
    await testDb.reset();
    fetchMock.mockReset().mockImplementation(async () => new Response('{"id":"1"}'));
  });

  async function enable(config: Record<string, unknown> = {}) {
    await testDb.db.insert(schema.integrations).values({
      name: 'mastodon',
      enabled: true,
      config: { instanceUrl: 'social.example', accessToken: encryptSecret('t'), ...config },
    });
  }
  const posts = () => testDb.db.select().from(schema.goLivePosts).orderBy(schema.goLivePosts.id);
  const bodies = () =>
    fetchMock.mock.calls.map(([, i]) => [i.method, i.body && JSON.parse(i.body)]);
  const online = (platform: string, seconds: number, data = {}) =>
    handleStreamEvent(testDb.db, event(platform, 'stream.online', at(seconds), data), at(seconds));
  const offline = (platform: string, seconds: number) =>
    handleStreamEvent(testDb.db, event(platform, 'stream.offline', at(seconds)), at(seconds));

  it('plans nothing when no network is switched on', async () => {
    await online('twitch', 0);
    await tick(testDb.db, at(120));
    expect(await posts()).toHaveLength(0);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('posts once after the delay, however many platforms go live', async () => {
    await enable();
    await online('twitch', 0, { title: 'Boss rush', categoryName: 'Hades' });
    await online('youtube', 10, { title: 'other', url: 'https://youtube.example/w' });
    await tick(testDb.db, at(30));
    expect(fetchMock).not.toHaveBeenCalled();
    await testDb.db
      .insert(schema.platformAccounts)
      .values({ platform: 'twitch', role: 'streamer', username: 'Tester' });

    await tick(testDb.db, at(61));
    await online('twitch', 70);
    await online('kick', 80);
    await tick(testDb.db, at(200));

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(bodies()[0][1].status).toBe(
      '🔴 Live now: Boss rush\nPlaying: Hades\nhttps://twitch.tv/tester',
    );
    expect((await posts())[0]).toMatchObject({ status: 'posted', remoteId: '1' });
  });

  it('rides out a dropped connection, then updates the post once the stream is over', async () => {
    await enable({ updateOnEnd: true, endDelayMinutes: 5, link: 'https://me.example' });
    await online('twitch', 0, { title: 'A' });
    await tick(testDb.db, at(61));
    await offline('twitch', 100);
    await tick(testDb.db, at(101));
    await online('twitch', 200);
    await tick(testDb.db, at(500));
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await offline('twitch', 600);
    await tick(testDb.db, at(601));
    await tick(testDb.db, at(800));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await tick(testDb.db, at(902));

    expect(bodies()[1]).toEqual([
      'PUT',
      { status: 'The stream has ended. Thanks for watching: A\nhttps://me.example' },
    ]);
    expect((await posts())[0].status).toBe('ended');

    // The next stream gets its own post.
    await online('twitch', 2000);
    expect(await posts()).toHaveLength(2);
  });

  it('deletes the post when asked to', async () => {
    await enable({ deleteOnEnd: true, updateOnEnd: true, endDelayMinutes: 0 });
    await online('tiktok', 0);
    await tick(testDb.db, at(61));
    await offline('tiktok', 100);
    await tick(testDb.db, at(101));
    await tick(testDb.db, at(102));
    expect(bodies()[1][0]).toBe('DELETE');
  });

  it('never posts for a stream that ended before the post was due', async () => {
    await enable({ endDelayMinutes: 1 });
    await online('twitch', 0);
    await offline('twitch', 10);
    await tick(testDb.db, at(65));
    await tick(testDb.db, at(130));
    expect(fetchMock).not.toHaveBeenCalled();
    expect((await posts())[0].status).toBe('cancelled');
  });

  it('retries a server error and gives up at once on a bad token', async () => {
    await enable();
    fetchMock.mockImplementationOnce(async () => new Response('', { status: 500 }));
    await online('twitch', 0);
    await tick(testDb.db, at(61));
    await tick(testDb.db, at(70));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await tick(testDb.db, at(95));
    expect((await posts())[0].status).toBe('posted');

    await testDb.reset();
    await enable();
    fetchMock.mockReset().mockImplementation(async () => new Response('no', { status: 401 }));
    await online('twitch', 0);
    await tick(testDb.db, at(61));
    await tick(testDb.db, at(600));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect((await posts())[0]).toMatchObject({ status: 'failed', attempts: 1 });
  });

  it('ignores an old online event replayed after an outage', async () => {
    await enable();
    await handleStreamEvent(testDb.db, event('twitch', 'stream.online', at(0)), at(7200));
    expect(await posts()).toHaveLength(0);
  });

  const HOUR = 3600;
  /** The session core keeps and the connectors' heartbeat refreshes. */
  const session = (platform: string, from: number, seen: number) =>
    testDb.db
      .insert(schema.streamSessions)
      .values({ platform, startedAt: at(from), lastSeenAt: at(seen) });

  it('posts again after a missed offline once the heartbeat has gone quiet', async () => {
    await enable();
    await online('twitch', 0);
    await session('twitch', 0, HOUR);
    await tick(testDb.db, at(61));
    await online('twitch', 5 * HOUR);
    expect(await posts()).toHaveLength(2);
  });

  it('keeps a stream longer than a day live while it is seen', async () => {
    await enable();
    await online('twitch', 0);
    await tick(testDb.db, at(61));
    await session('twitch', 0, 30 * HOUR);
    await tick(testDb.db, at(30 * HOUR));
    await online('youtube', 30 * HOUR + 1);
    await tick(testDb.db, at(30 * HOUR + 700));
    const [post, ...more] = await posts();
    expect(more).toHaveLength(0);
    expect(post).toMatchObject({ status: 'posted', offlineSince: null, closedAt: null });
  });

  it('does not announce the same stream twice after a long connector outage', async () => {
    await enable({ endDelayMinutes: 0 });
    const data = { startedAt: at(-30).toISOString() };
    await handleStreamEvent(testDb.db, event('twitch', 'stream.online', at(0), data), at(0));
    await tick(testDb.db, at(61));
    await session('twitch', 0, 600);
    await tick(testDb.db, at(3 * HOUR));
    await tick(testDb.db, at(3 * HOUR + 5));
    const back = at(3 * HOUR + 60);
    await handleStreamEvent(testDb.db, event('twitch', 'stream.online', back, data), back);
    expect(await posts()).toHaveLength(1);
  });

  it('posts for a Kick-only stream from its livestream.status.updated webhook', async () => {
    await enable();
    const draft = livestreamStatus({
      broadcaster: { user_id: 123, username: 'me', channel_slug: 'me' },
      is_live: true,
      title: 'Kick night',
      started_at: at(0).toISOString(),
      ended_at: null,
    });
    await handleStreamEvent(
      testDb.db,
      { ...draft, id: 'k', timestamp: at(0).toISOString() } as StreamEvent,
      at(0),
    );
    await tick(testDb.db, at(61));
    expect((await posts())[0].status).toBe('posted');
  });

  it('never mentions an account from a viewer-written title', async () => {
    await enable();
    await handleStreamEvent(
      testDb.db,
      event('twitch', 'stream.online', at(0), { title: 'hi @someone@example.social' }),
      at(0),
    );
    await tick(testDb.db, at(61));
    expect((await posts())[0].text).toContain('@\u200bsomeone@example.social');
  });

  it('plans the post on the next try when the database failed half way', async () => {
    await enable({ delaySeconds: 0 });
    const online = event('twitch', 'stream.online', at(0));
    await testDb.db.execute('ALTER TABLE go_live_posts RENAME TO away');
    await expect(handleStreamEvent(testDb.db, online, at(0))).rejects.toThrow();
    await testDb.db.execute('ALTER TABLE away RENAME TO go_live_posts');

    await handleStreamEvent(testDb.db, online, at(40));
    await handleStreamEvent(testDb.db, online, at(80)); // and a third time changes nothing
    expect(await posts()).toHaveLength(1);
  });

  it('a late offline does not end the stream that began after it', async () => {
    await enable({ delaySeconds: 0 });
    await handleStreamEvent(testDb.db, event('twitch', 'stream.online', at(60)), at(60));
    await handleStreamEvent(testDb.db, event('twitch', 'stream.offline', at(30)), at(90), true);
    const [twitch] = await testDb.db.select().from(schema.goLivePlatforms);
    expect(twitch?.live).toBe(true);
    await handleStreamEvent(testDb.db, event('twitch', 'stream.offline', at(100)), at(140), true);
    const [ended] = await testDb.db.select().from(schema.goLivePlatforms);
    expect(ended?.live).toBe(false);
  });
});
