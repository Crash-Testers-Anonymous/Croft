/** One seen_viewers table for the panic button and the pickers, on a real Postgres. */
import {
  findSeenViewers,
  listSeenViewers,
  platformAccounts,
  rememberViewers,
  replaceChatters,
  seenViewers,
} from '@streamtool/db';
import type { StreamEvent } from '@streamtool/shared';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startTestDatabase, type TestDatabase } from '../../db/test/testcontainer.js';
import { addFriend, findPeople } from '../../overlays/src/shoutout-friends.js';
import { logInboundEvent } from '../src/logging.js';
import { PanicService, pgKnownStore, pgPanicStore } from '../src/twitch-tools/panic.js';
import { panicSettingsSchema } from '../src/twitch-tools/settings.js';
import { fakeTwitch } from '../src/twitch-tools/test-fakes.js';
import { resetSeenViewers } from '../src/viewer/presence.js';

const HATE = 'you are all terrible people';
const DAY = 86_400_000;
let seq = 0;

const event = (type: StreamEvent['type'], userId: string, data = {}): StreamEvent => ({
  id: String(++seq),
  timestamp: new Date().toISOString(),
  platform: 'twitch',
  type,
  source: { userId, username: `login${userId}`, displayName: `Name${userId}` },
  data,
});

describe('seen viewers (real Postgres)', () => {
  let testDb: TestDatabase;
  beforeAll(async () => {
    testDb = await startTestDatabase();
  }, 90_000);
  afterAll(async () => {
    await testDb.stop();
  });
  beforeEach(async () => {
    await testDb.reset();
    resetSeenViewers();
  });
  const db = () => testDb.db;
  const names = async () => (await listSeenViewers(db())).map((v) => v.displayName).sort();

  function panic() {
    const members = new Map<string, Map<string, number>>();
    return new PanicService({
      store: pgPanicStore(db()),
      known: pgKnownStore(db()),
      window: {
        add: async (key, added, at) => {
          members.set(
            key,
            new Map([...(members.get(key) ?? []), ...added.map((m) => [m, at] as const)]),
          );
        },
        count: async (key, at) => [...(members.get(key) ?? [])].filter(([, t]) => t >= at).length,
        since: async (key, at) => [...(members.get(key) ?? [])].filter(([, t]) => t >= at),
        clear: async () => {},
      },
      settings: async () => panicSettingsSchema.parse({ messageThreshold: 3 }),
      twitch: fakeTwitch(),
      say: async () => {},
      command: async () => {},
      getVariable: async () => null,
      setVariable: async () => {},
      hasScope: async () => true,
    });
  }

  it('does not take the wave for known because it was seen during the wave', async () => {
    await rememberViewers(
      db(),
      [{ platform: 'twitch', userId: '1', username: 'regular', displayName: 'Regular' }],
      { at: new Date(Date.now() - DAY) },
    );
    const service = panic();
    const both = async (e: StreamEvent) => {
      await logInboundEvent(e, db()); // the pickers' writer goes first, the worst order
      await service.observe(e);
    };
    for (const id of ['1', '2', '3', '5']) {
      await both(event('chat.message', id, { text: HATE, userLevel: 'everyone' }));
    }
    // Get Chatters reads the whole room during the wave as well.
    await replaceChatters(
      db(),
      'twitch',
      ['1', '2', '3', '5'].map((id) => ({ userId: id, username: `login${id}`, displayName: id })),
    );
    await both(event('chat.message', '2', { text: HATE, userLevel: 'everyone' }));
    await both(event('chat.message', '4', { text: HATE, userLevel: 'vip' }));
    await service.activate('test');
    const { accounts } = await service.state();
    expect(accounts.map((a) => a.userId).sort()).toEqual(['2', '3', '5']);
  });

  it('never moves first_seen and never takes privileged away', async () => {
    const viewer = { platform: 'twitch', userId: '1', username: 'a', displayName: 'A' };
    const first = new Date(Date.now() - DAY);
    await rememberViewers(db(), [viewer], { at: first, privileged: true });
    await rememberViewers(db(), [{ ...viewer, displayName: 'Renamed' }]);
    const [row] = await db().select().from(seenViewers).where(eq(seenViewers.userId, '1'));
    expect(row).toMatchObject({ firstSeenAt: first, privileged: true, displayName: 'Renamed' });
    expect(row.lastSeenAt.getTime()).toBeGreaterThan(first.getTime());
  });

  it('does not lose a batch to one name the database refuses', async () => {
    await pgKnownStore(db()).seen(
      ['ok', 'b\0ad'].map((name, i) => ({
        platform: 'twitch',
        userId: String(i),
        username: name,
        displayName: name,
        at: new Date(),
        privileged: false,
      })),
    );
    expect(await names()).toEqual(['bad', 'ok']);
  });

  it('knows an account by any table, and nobody by what the wave itself left', async () => {
    const before = new Date(Date.now() - 300_000);
    const old = sql`now() - interval '1 day'`;
    await db().execute(sql`INSERT INTO seen_viewers (platform, user_id, username, first_seen_at, privileged) VALUES
      ('twitch', 'seen', 'x', ${old}, false), ('twitch', 'vip', 'x', now(), true), ('twitch', 'new', 'x', now(), false)`);
    await db().execute(sql`INSERT INTO loyalty_points (platform, user_id, username, balance) VALUES
      ('twitch', 'points', 'x', 5), ('twitch', 'new', 'x', 0)`);
    await db().execute(sql`INSERT INTO active_viewers (platform, user_id, username, joined_at) VALUES
      ('twitch', 'watching', 'x', ${old}), ('twitch', 'new', 'x', now())`);
    await db().execute(sql`INSERT INTO chat_messages (platform, user_id, username, content, timestamp) VALUES
      ('twitch', 'chatted', 'x', 'x', ${old}), ('twitch', 'new', 'x', 'x', now()), ('kick', 'new', 'x', 'x', ${old})`);
    await db().execute(sql`INSERT INTO events (platform, type, source_user_id, created_at) VALUES
      ('twitch', 'follow', 'followed', ${old}), ('twitch', 'subscribe', 'subbed', now()), ('twitch', 'follow', 'new', now())`);
    await db().execute(sql`INSERT INTO temp_vips (user_id, username, status, expires_at) VALUES
      ('tempvip', 'x', 'removed', now())`);
    const ids = [
      'new',
      'seen',
      'vip',
      'points',
      'watching',
      'chatted',
      'followed',
      'subbed',
      'tempvip',
      'nobody',
    ];
    const known = await pgKnownStore(db()).knownBefore(
      ids.map((userId) => ({ platform: 'twitch', userId, before })),
    );
    expect(ids.filter((_, i) => !known[i])).toEqual(['new', 'nobody']);
  });

  it('offers viewers to both pickers, without bots, own accounts, donors and id-less names', async () => {
    await db().insert(platformAccounts).values({
      platform: 'twitch',
      role: 'bot',
      externalUserId: '900',
      username: 'mybot',
      accessTokenEncrypted: 'x',
    });
    const seen = (platform: string, userId: string, username: string) => ({
      platform,
      userId,
      username,
      displayName: username,
    });
    await rememberViewers(db(), [
      seen('twitch', '1', 'viewer_one'),
      seen('twitch', '900', 'mybot'),
      seen('twitch', '901', 'nightbot'),
      seen('twitch', '', 'viewer_anonymous'),
      seen('paypal', 'paypal:x@example.com', 'viewer_donor'),
    ]);
    expect(await names()).toEqual(['viewer_one']);
    expect((await findPeople(db(), 'viewer')).map((p) => p.userId)).toEqual(['1']);
    expect(await findPeople(db(), 'bot')).toEqual([]);
    expect(await findSeenViewers(db(), 'nightbot')).toEqual([]);
    expect(await addFriend(db(), 'twitch', '1')).toBe(true);
    expect(await addFriend(db(), 'twitch', '2')).toBe(false);
  });
});
