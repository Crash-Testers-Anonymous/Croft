/**
 * Viewer features against real Postgres, fed with the events the connectors really build: the
 * YouTube and Kick mappers, the TikTok normaliser, Twitch's IRC join (no user id) and Get Chatters.
 */
import {
  activeViewers,
  findSeenViewers,
  getMonthLeaders,
  getViewerStanding,
  platformAccounts,
  replaceChatters,
  saveViewerSettings,
  streamSessions,
  viewerCheckins,
  viewerLurkers,
  viewerMonth,
  viewerWalkons,
  viewerWatchTime,
} from '@streamtool/db';
import type { ActionStepContext, StreamEvent } from '@streamtool/shared';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { startTestDatabase, type TestDatabase } from '../../db/test/testcontainer.js';
import { chatMessage as kickChat } from '../../kick/src/normalize.js';
import { normalizeViewerJoin } from '../../tiktok/src/normalize.js';
import { mapLiveChatMessageToEvent } from '../../youtube/src/events.js';

const published = vi.hoisted(
  () =>
    [] as Array<{
      target: string;
      type: string;
      payload: { overlay: string; data: { name: string } };
    }>,
);
vi.mock('../src/redis.js', async (original) => ({
  ...(await original<typeof import('../src/redis.js')>()),
  publishCommand: async (_publisher: unknown, command: (typeof published)[number]) => {
    published.push(command);
  },
}));

import { clearAllCached } from '../src/cached.js';
import { logInboundEvent } from '../src/logging.js';
import { registerViewerSteps } from '../src/plugins/builtin/viewers.js';
import { actionStepRegistry } from '../src/plugins/registry.js';
import { adjustLoyaltyBalance } from '../src/repo/loyalty.js';
import { startStreamSession } from '../src/repo/sessions.js';
import { accrueWatchTimePoints, pruneStaleActiveViewers } from '../src/repo/viewers.js';
import { resetSeenViewers } from '../src/viewer/presence.js';

const HOUR = 3_600_000;
let seq = 0;

const stamp = (draft: Omit<StreamEvent, 'id' | 'timestamp'>, at = new Date()): StreamEvent => ({
  ...draft,
  id: String(++seq),
  timestamp: at.toISOString(),
});

const youtube = (channelId: string, name: string, text: string) =>
  stamp(
    mapLiveChatMessageToEvent({
      id: `m${seq}`,
      snippet: { type: 'textMessageEvent', textMessageDetails: { messageText: text } },
      authorDetails: { channelId, displayName: name },
    })!,
  );
const kick = (id: number, name: string, content: string) =>
  stamp(kickChat({ sender: { id, username: name }, content })!);
const twitch = (userId: string, login: string, type: StreamEvent['type'] = 'chat.message') =>
  stamp({
    platform: 'twitch',
    type,
    source: { userId, username: login, displayName: login },
    data: type === 'chat.command' ? { command: 'checkin', args: [] } : { text: 'hi' },
  });

describe('viewer features fed by connector events (real Postgres)', () => {
  let testDb: TestDatabase;

  beforeAll(async () => {
    testDb = await startTestDatabase();
    registerViewerSteps({ db: testDb.db, publisher: {} as never, wsBroadcast: () => {} });
  }, 60_000);

  afterAll(async () => {
    await testDb.stop();
  });

  beforeEach(async () => {
    await testDb.reset();
    resetSeenViewers();
    clearAllCached();
    published.length = 0;
  });

  const db = () => testDb.db;
  const see = (event: StreamEvent) => logInboundEvent(event, db());
  const run = (type: string, event: StreamEvent) =>
    actionStepRegistry.get(type)!.execute({ event } as ActionStepContext, {});
  const walkonShows = () => published.filter((c) => c.payload.overlay === 'walk-on');
  const minutes = async () =>
    (await db().select().from(viewerWatchTime)).map((r) => `${r.platform}:${r.userId}`).sort();

  it('counts Twitch watch time from Get Chatters, not from the id-less IRC join', async () => {
    await db().insert(platformAccounts).values({
      platform: 'twitch',
      role: 'bot',
      externalUserId: '900',
      username: 'mybot',
      accessTokenEncrypted: 'x',
    });
    await see(
      stamp({
        platform: 'twitch',
        type: 'viewer.join',
        source: { userId: '', username: 'alice', displayName: 'alice' },
        data: {},
      }),
    );
    expect(await db().select().from(activeViewers)).toEqual([]);

    await replaceChatters(db(), 'twitch', [
      { userId: '1', username: 'alice', displayName: 'Alice' },
      { userId: '900', username: 'mybot', displayName: 'MyBot' },
      { userId: '2', username: 'nightbot', displayName: 'Nightbot' },
    ]);
    await accrueWatchTimePoints(db(), {}, 1);
    expect(await minutes()).toEqual(['twitch:1']);

    await replaceChatters(db(), 'twitch', []);
    expect(await db().select().from(activeViewers)).toEqual([]);
  });

  it('counts YouTube and Kick chatters for a window while live, and TikTok joins', async () => {
    await see(kick(7, 'early', 'hello')); // nothing is live yet
    await startStreamSession(db(), 'youtube');
    await see(youtube('UC1', 'Yuri', 'hello'));
    await see(kick(8, 'Kit', 'hello'));
    await see(kick(9, 'Botrix', 'beep'));
    await see(
      stamp(normalizeViewerJoin({ user: { userId: 't1', username: 'tia', displayName: 'Tia' } })),
    );
    await accrueWatchTimePoints(db(), {}, 1);
    expect(await minutes()).toEqual(['kick:kick:8', 'tiktok:t1', 'youtube:UC1']);

    await db()
      .update(activeViewers)
      .set({ lastSeenAt: new Date(Date.now() - 7 * 60_000) });
    await pruneStaleActiveViewers(db(), 5 * 60_000);
    const left = (await db().select().from(activeViewers)).map((r) => r.platform).sort();
    expect(left).toEqual(['kick', 'youtube']);
  });

  it('matches a YouTube walk-on by user id, picked by display name', async () => {
    await startStreamSession(db(), 'youtube');
    await see(youtube('UC1', 'Yuri', 'hello'));
    expect(await findSeenViewers(db(), 'nobody')).toEqual([]);
    const [found] = await findSeenViewers(db(), 'Yuri (youtube)');
    expect(found).toMatchObject({ platform: 'youtube', userId: 'UC1' });
    await db()
      .insert(viewerWalkons)
      .values({ platform: 'youtube', userId: found.userId, displayName: found.displayName });

    await saveViewerSettings(db(), { hiddenUsers: [] });
    await run('walkon.play', youtube('UC1', 'Yuri', 'hi all'));
    await run('walkon.play', youtube('UC1', 'Yuri', 'again'));
    expect(walkonShows()).toHaveLength(1);
    expect(walkonShows()[0].payload.data.name).toBe('Yuri');
  });

  it('keeps the walk-on after a blocked message and ignores our own posts', async () => {
    await startStreamSession(db(), 'youtube');
    await db()
      .insert(viewerWalkons)
      .values({ platform: 'youtube', userId: 'UCbot', displayName: 'Helper' });
    const own = youtube('UCbot', 'Helper', 'a post');
    own.data = { ...own.data, fromSelf: true };
    await db()
      .insert(viewerLurkers)
      .values({
        platform: 'youtube',
        userId: 'UCbot',
        username: 'Helper',
        since: new Date(Date.now() - HOUR),
      });
    await run('walkon.play', own);
    await run('lurk.return', own);
    expect(walkonShows()).toEqual([]);
    expect(await db().select().from(viewerLurkers)).toHaveLength(1);

    await saveViewerSettings(db(), { hiddenUsers: ['helper'] });
    await run('walkon.play', youtube('UCbot', 'Helper', 'blocked'));
    await saveViewerSettings(db(), { hiddenUsers: [] });
    await run('walkon.play', youtube('UCbot', 'Helper', 'fine now'));
    expect(walkonShows()).toHaveLength(1);
  });

  it('starts a new stream after a missed offline event', async () => {
    const yesterday = new Date(Date.now() - 20 * HOUR);
    await db()
      .insert(streamSessions)
      .values({ platform: 'twitch', startedAt: yesterday, lastSeenAt: yesterday });
    await db()
      .insert(viewerWalkons)
      .values({ platform: 'twitch', userId: '1', displayName: 'alice', lastPlayedAt: yesterday });
    await db().insert(viewerCheckins).values({
      platform: 'twitch',
      userId: '1',
      username: 'alice',
      streak: 1,
      total: 1,
      lastCheckinAt: yesterday,
    });
    // Stale and not yet replaced: nothing is live.
    await run('walkon.play', twitch('1', 'alice'));
    expect(walkonShows()).toEqual([]);

    await startStreamSession(db(), 'twitch');
    await run('checkin.claim', twitch('1', 'alice', 'chat.command'));
    await run('walkon.play', twitch('1', 'alice'));
    const [row] = await db().select().from(viewerCheckins);
    expect(row).toMatchObject({ streak: 2, total: 2 });
    expect(walkonShows()).toHaveLength(1);
  });

  it('does not break a YouTube streak with a Twitch-only stream', async () => {
    const at = (hoursAgo: number) => new Date(Date.now() - hoursAgo * HOUR);
    await db()
      .insert(streamSessions)
      .values([
        { platform: 'youtube', startedAt: at(72), endedAt: at(70) },
        { platform: 'twitch', startedAt: at(48), endedAt: at(46) },
      ]);
    await db()
      .insert(viewerCheckins)
      .values({
        platform: 'youtube',
        userId: 'UC1',
        username: 'Yuri',
        streak: 4,
        total: 4,
        lastCheckinAt: at(71),
      });
    await startStreamSession(db(), 'youtube');
    await run('checkin.claim', youtube('UC1', 'Yuri', '!checkin'));
    const [row] = await db().select().from(viewerCheckins);
    expect(row.streak).toBe(5);
  });

  it('shows display names, never a channel id, and hides by display name', async () => {
    await startStreamSession(db(), 'youtube');
    await see(youtube('UC1', 'Yuri', 'hello'));
    await run('checkin.claim', youtube('UC1', 'Yuri', '!checkin'));
    await accrueWatchTimePoints(db(), {}, 5);
    await adjustLoyaltyBalance(db(), 'youtube', 'UCunknown', 'UCunknown', 500, 'adjust');

    const month = viewerMonth();
    expect((await getMonthLeaders(db(), month, 'points')).map((l) => l.username)).toEqual(['Yuri']);
    const [checkin] = await db().select().from(viewerCheckins);
    expect(checkin.username).toBe('Yuri');

    await saveViewerSettings(db(), { hiddenUsers: ['yuri'] });
    expect(await getMonthLeaders(db(), month, 'points')).toEqual([]);
    await saveViewerSettings(db(), { hiddenUsers: [] });
  });

  it('never lowers rank or place for points charged, by any step', async () => {
    const add = (delta: number, reason: string) =>
      adjustLoyaltyBalance(db(), 'twitch', '1', 'alice', delta, reason);
    await add(100, 'adjust');
    await add(-30, 'points.subtract');
    await add(-40, 'roulette');
    await add(25, 'roulette');
    await add(-10_000, 'points.subtract'); // only what was there is taken and logged
    expect((await getViewerStanding(db(), 'twitch', '1')).points).toBe(100);
    const [leader] = await getMonthLeaders(db(), viewerMonth(), 'points');
    expect(leader.points).toBe(100);
  });

  it('indexes the month query', async () => {
    const result = await db().execute(
      sql`SELECT indexname FROM pg_indexes WHERE indexname = 'loyalty_ledger_created_idx'`,
    );
    expect(result.rows).toHaveLength(1);
  });
});
