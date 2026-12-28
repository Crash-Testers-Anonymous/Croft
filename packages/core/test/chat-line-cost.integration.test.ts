/**
 * What a chat line costs with every seeded action switched on: no database query for a viewer who
 * has nothing to do with lurking, walk-ons, avatars or translation, and still no lurker or walk-on
 * missed (STREAM-79). Real Postgres.
 */
import { randomUUID } from 'node:crypto';
import { viewerLurkers, viewerWalkons } from '@streamtool/db';
import type { StreamEvent } from '@streamtool/shared';
import { clearAllCached } from '@streamtool/shared';
import type { Redis } from 'ioredis';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { startTestDatabase, type TestDatabase } from '../../db/test/testcontainer.js';
import { handleInboundEvent } from '../src/executor.js';
import { avatarsArrived } from '../src/plugins/builtin/screen-avatars.js';
import { invalidateActionCache, loadEnabledEventActions } from '../src/repo/actions.js';
import { invalidateAutomodRulesCache } from '../src/repo/automod.js';
import { forgetAllAvatars } from '../src/repo/avatars.js';
import { hideViewer, setScreenSettings } from '../src/repo/screen.js';
import { harness } from './screen-steps.js';
import { readSeeds, type Seeds, switchEverythingOn } from './seeded-actions.js';

let t: TestDatabase;
let h: ReturnType<typeof harness>;
let seeds: Seeds;

beforeAll(async () => {
  t = await startTestDatabase();
  seeds = await readSeeds(t.db);
  h = harness(t);
  let used = 0;
  Object.assign(h.publisher, {
    incr: async () => ++used,
    expire: async () => 1,
    set: async () => 'OK',
  } as Partial<Redis>);
}, 60_000);
afterAll(async () => {
  await t.stop();
});

const restart = () => {
  clearAllCached();
  forgetAllAvatars();
  invalidateActionCache();
  invalidateAutomodRulesCache();
};
beforeEach(async () => {
  await t.reset();
  restart();
  await switchEverythingOn(t.db, seeds);
  h.sent.length = 0;
});
afterEach(() => {
  vi.useRealTimers();
});

async function say(
  userId: string,
  text = 'just a plain line',
  data: object = {},
  type = 'chat.message',
) {
  const event = {
    id: randomUUID(),
    timestamp: new Date().toISOString(),
    platform: 'twitch',
    type,
    source: { userId, username: `login${userId}`, displayName: `Name${userId}` },
    data: { text, userLevel: 'everyone', ...data },
  } as StreamEvent;
  await handleInboundEvent(event, await loadEnabledEventActions(t.db), {
    db: t.db,
    publisher: h.publisher,
  });
  await avatarsArrived();
}
const lurk = (userId: string) =>
  say(userId, '', { command: 'lurk', args: [], rawText: '!lurk' }, 'chat.command');
const welcomes = () => h.replies().filter((r) => r.startsWith('Welcome back'));
const walkons = () => h.overlay('walk-on').length;
const avatars = () => h.overlay('avatars').map((e) => `${e.type} ${e.data.id}`);
const later = (ms: number) => vi.setSystemTime(Date.now() + ms);

it('asks the database nothing for a plain line', async () => {
  await say('plain'); // reads the settings, and who lurks or has a walk-on
  const query = vi.spyOn(t.db.$client, 'query');
  for (let i = 0; i < 50; i++) await say('plain', `plain line number ${i}`);
  expect(query.mock.calls).toEqual([]);
  query.mockRestore();
  expect(avatars()).toHaveLength(51); // each line still moves the character
});

it('looks up a crowd of new viewers together', async () => {
  await say('plain');
  const query = vi.spyOn(t.db.$client, 'query');
  await Promise.all(Array.from({ length: 300 }, (_, i) => say(`new${i}`)));
  expect(query.mock.calls.length).toBeLessThan(10);
  query.mockRestore();
  expect(new Set(avatars()).size).toBe(301);
});

it('welcomes a lurker back once, also after a restart', async () => {
  await say('plain');
  vi.useFakeTimers({ toFake: ['Date'] });
  await lurk('a');
  await lurk('b');
  later(60_000);
  await say('a');
  await say('a');
  expect(welcomes()).toEqual(['Welcome back Namea, you were away 1m.']);
  restart();
  await say('b');
  expect(welcomes()).toHaveLength(2);
});

it('sees within seconds what another process wrote', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  await say('a');
  await t.db.insert(viewerWalkons).values({ platform: 'twitch', userId: 'a', displayName: 'A' });
  await t.db.insert(viewerLurkers).values({
    platform: 'twitch',
    userId: 'a',
    username: 'A',
    since: new Date(Date.now() - 60_000),
  });
  later(5_000);
  await say('a');
  expect(walkons()).toBe(1);
  expect(welcomes()).toHaveLength(1);
});

it('takes a hidden viewer and a switched-off game off the screen at once', async () => {
  await say('a');
  await say('b');
  h.sent.length = 0;
  await hideViewer(t.db, 'twitch', 'logina');
  await say('a');
  await say('b');
  expect(avatars()).toEqual(['avatar.seen twitch:b']);
  await setScreenSettings(t.db, 'avatars', { enabled: false });
  await say('b');
  expect(avatars()).toHaveLength(1);
});
