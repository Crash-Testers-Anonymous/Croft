/**
 * The screen games through the real engine: the actions the migration seeds, the real trigger
 * matching, and events made by the Twitch and YouTube connectors' own mapping code.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { avatarProfiles, dropThrows, screenBlocks } from '@streamtool/db';
import type { StreamEvent } from '@streamtool/shared';
import { clearAllCached } from '@streamtool/shared';
import type { Redis } from 'ioredis';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { startTestDatabase, type TestDatabase } from '../../db/test/testcontainer.js';
import * as twitch from '../../twitch/src/normalize.js';
import { mapLiveChatMessageToEvent } from '../../youtube/src/events.js';
import { handleInboundEvent } from '../src/executor.js';
import { avatarsArrived } from '../src/plugins/builtin/screen-avatars.js';
import * as repo from '../src/repo.js';
import { harness } from './screen-steps.js';

type Draft = Omit<StreamEvent, 'id' | 'timestamp'>;

const chat = vi.hoisted(() => ({
  handlers: {} as Record<string, (...args: unknown[]) => unknown>,
  published: [] as unknown[],
}));
vi.mock('@twurple/chat', () => ({
  // Every on<Event> registration is recorded, so a test can fire it.
  ChatClient: function ChatClient() {
    return new Proxy(
      {},
      {
        get: (_t, key: string) => (handler: (...args: unknown[]) => unknown) => {
          chat.handlers[key] = handler;
        },
      },
    );
  },
}));
vi.mock('../../twitch/src/redis.js', () => ({
  publishEvent: async (_r: unknown, draft: unknown) => {
    chat.published.push(draft);
  },
}));

let t: TestDatabase;
let h: ReturnType<typeof harness>;
let publisher: Redis;

beforeAll(async () => {
  t = await startTestDatabase();
  h = harness(t);
  publisher = { publish: h.publisher.publish, set: async () => 'OK' } as unknown as Redis;
  const { TwitchChatClient } = await import('../../twitch/src/chat.js');
  new TwitchChatClient({ authProvider: {} as never, channelLogin: 'c', publisher });
});
afterAll(async () => {
  await t.stop();
});
beforeEach(async () => {
  // Not t.reset(): the seeded actions are what is under test.
  for (const table of [
    'screen_blocks',
    'screen_game_settings',
    'avatar_profiles',
    'pokedex_entries',
    'drop_throws',
    'catch_spawns',
    'loyalty_points',
  ]) {
    await t.db.execute(`TRUNCATE TABLE ${table} RESTART IDENTITY CASCADE`);
  }
  repo.invalidateActionCache();
  clearAllCached();
  repo.forgetAllAvatars();
  h.sent.length = 0;
  chat.published.length = 0;
});

const fire = async (draft: Draft) => {
  await handleInboundEvent(
    { id: 'e', timestamp: new Date().toISOString(), ...draft } as StreamEvent,
    await repo.loadEnabledEventActions(t.db),
    { db: t.db, publisher },
  );
  await avatarsArrived();
};
const enable = (game: 'catch' | 'drop' | 'avatars', more: object = {}) =>
  repo.setScreenSettings(t.db, game, { enabled: true, ...more });
const blocks = () => t.db.select().from(screenBlocks);
const minutesLeft = (until: Date | null) =>
  until === null ? null : Math.round((until.getTime() - Date.now()) / 60_000);

/** A YouTube chat line the way the YouTube poller maps it. */
const youtube = (channel: string, name: string, text: string) =>
  mapLiveChatMessageToEvent({
    id: 'm',
    snippet: { type: 'textMessageEvent', textMessageDetails: { messageText: text } },
    authorDetails: { channelId: channel, displayName: name },
  }) as Draft;
const youtubeBan = (channel: string, name: string, details: object) =>
  mapLiveChatMessageToEvent({
    id: 'b',
    snippet: {
      type: 'userBannedEvent',
      userBannedDetails: {
        bannedUserDetails: { channelId: channel, displayName: name },
        ...details,
      },
    },
  }) as Draft;
const banned = { userId: '7', userName: 'troll', userDisplayName: 'Troll' };
/** Bans and timeouts come from Twitch chat, only an unban comes from EventSub. */
const twitchBan = async () => {
  await chat.handlers.onBan('#c', 'troll', { targetUserId: '7' });
  return chat.published.at(-1) as Draft;
};
const chatTimeout = async (seconds: number) => {
  await chat.handlers.onTimeout('#c', 'troll', seconds, { targetUserId: '7' });
  return chat.published.at(-1) as Draft;
};

describe('bans and timeouts', () => {
  it.each([
    ['Twitch chat timeout (durationSeconds)', () => chatTimeout(1200), 20],
    [
      'YouTube temporary ban (banDurationSeconds)',
      async () => youtubeBan('7', 'Troll', { banType: 'temporary', banDurationSeconds: '300' }),
      5,
    ],
    ['a timeout without a usable time', () => chatTimeout(Number.NaN), 10],
    [
      'a temporary ban without a time',
      async () => youtubeBan('7', 'Troll', { banType: 'temporary' }),
      10,
    ],
    ['a permanent Twitch ban', twitchBan, null],
    [
      'a permanent YouTube ban',
      async () => youtubeBan('7', 'Troll', { banType: 'permanent' }),
      null,
    ],
  ])('%s', async (_name, make, minutes) => {
    await enable('avatars');
    await fire(await make());
    const rows = await blocks();
    expect(rows).toHaveLength(1);
    expect(minutesLeft(rows[0].until)).toBe(minutes);
  });

  it('an unban lifts the platform block but not a manual hide', async () => {
    await enable('avatars');
    await fire(await twitchBan());
    await fire(twitch.unban({ ...banned, moderatorId: '1', moderatorName: 'mod' } as never));
    expect(await blocks()).toHaveLength(0);

    await repo.hideViewer(t.db, 'twitch', 'troll');
    await fire(await chatTimeout(60));
    await fire(twitch.unban({ ...banned, moderatorId: '1', moderatorName: 'mod' } as never));
    const rows = await blocks();
    expect(rows).toHaveLength(1);
    expect(rows[0].until).toBeNull();
  });

  it('does nothing while every screen game is off', async () => {
    await fire(await twitchBan());
    expect(await blocks()).toHaveLength(0);
    expect(h.sent).toHaveLength(0);
  });
});

describe('command matching', () => {
  it('!hugs runs only !hugs, in any case', async () => {
    await enable('avatars');
    await fire(youtube('UC1', 'Ann', '!HUGS off'));
    expect(h.replies()).toEqual(['Ann, hugs are off for you.']);
  });

  it('every seeded command runs its own action only', async () => {
    const actions = await repo.loadEnabledEventActions(t.db);
    const patterns = new Set<string>();
    for (const action of actions) {
      for (const match of JSON.stringify(action.trigger.conditionTree).matchAll(
        /"field": ?"command", ?"pattern": ?"([^"]+)"|"pattern": ?"([^"]+)", ?"field": ?"command"/g,
      )) {
        patterns.add(match[1] ?? match[2]);
      }
    }
    const { evaluateConditionTree } = await import('../src/conditions.js');
    for (const command of patterns) {
      const event = {
        id: 'e',
        timestamp: '',
        ...youtube('UC1', 'Ann', `!${command}`),
      };
      event.data = { ...event.data, userLevel: 'broadcaster' };
      const matched: string[] = [];
      for (const action of actions) {
        const tree = JSON.stringify(action.trigger.conditionTree);
        if (!tree.includes('"command"') || !tree.includes('pattern')) continue;
        if (
          await evaluateConditionTree(action.trigger.conditionTree as never, {
            event: event as StreamEvent,
            getVariable: async () => null,
          })
        ) {
          matched.push(action.name);
        }
      }
      expect({ command, matched }).toEqual({ command, matched: [`!${command}`] });
    }
    expect(patterns.size).toBeGreaterThan(20);
  });

  it('the seed skips a command that already exists in another letter case', async () => {
    const dir = fileURLToPath(new URL('../../db/drizzle/', import.meta.url));
    // By content: the migration is renumbered whenever main gains one first.
    const sqlText = readdirSync(dir)
      .filter((f) => f.endsWith('.sql'))
      .map((f) => readFileSync(`${dir}${f}`, 'utf8'))
      .find((text) => text.includes("'avatar.jump'")) as string;
    const seed = sqlText.slice(sqlText.indexOf('DO $$'));
    await t.db.execute(`DELETE FROM actions WHERE name = '!jump'`);
    await t.db.execute(`INSERT INTO actions (name) VALUES ('my jump')`);
    await t.db.execute(`INSERT INTO triggers (action_id, trigger_type, condition_tree)
      SELECT id, 'event', '{"kind":"clause","clause":{"kind":"keyword","field":"command","pattern":"JUMP"}}'
      FROM actions WHERE name = 'my jump'`);
    await t.db.execute(seed);
    const rows = await t.db.execute<{ n: string }>(
      `SELECT count(*) AS n FROM actions WHERE name = '!jump'`,
    );
    expect(Number(rows.rows[0].n)).toBe(0);
    // Put the seeded command back for the tests after this one.
    await t.db.execute(`DELETE FROM actions WHERE name = 'my jump'`);
    await t.db.execute(seed);
  });
});

describe('YouTube names', () => {
  it('shows the display name, never the channel id', async () => {
    await enable('drop', { entryCost: 0 });
    await fire(youtube('UCabc', 'Ann Example', '!drop'));
    expect((await repo.bestToday(t.db, new Date().toISOString().slice(0, 10)))?.name).toBe(
      'Ann Example',
    );
  });

  it('hides a viewer by display name, once per viewer, and says when nobody matches', async () => {
    await enable('avatars');
    await fire(youtube('UCabc', 'Ann Example', 'hello'));
    expect(await repo.hideViewer(t.db, 'youtube', '@ann example')).toMatchObject({ matched: 1 });
    await fire(youtubeBan('UCabc', 'Ann Example', { banType: 'permanent' }));
    const rows = await blocks();
    expect(rows.map((r) => r.viewer)).toEqual(['UCabc']);
    expect(await repo.avatarsOnScreen(t.db, 10, 20)).toHaveLength(0);

    expect(await repo.hideViewer(t.db, 'youtube', 'Nobody Here')).toMatchObject({ matched: 0 });
    expect(await blocks()).toHaveLength(1);
  });

  it('leaves hidden viewers out of the best of the day and the leader list', async () => {
    await enable('drop', { entryCost: 0 });
    await enable('catch', { balls: { poke: { cost: 0, rate: 1 } } });
    await repo.spawnPokemon(t.db, { id: 1, name: 'Bulbasaur' }, 90);
    await fire(youtube('UCabc', 'Ann', '!catch'));
    await fire(youtube('UCabc', 'Ann', '!drop'));
    const day = new Date().toISOString().slice(0, 10);
    await t.db.update(dropThrows).set({ score: 90 });
    expect(await repo.bestToday(t.db, day)).not.toBeNull();
    expect(await repo.topCatchers(t.db)).toHaveLength(1);
    await repo.hideViewer(t.db, 'youtube', 'Ann');
    expect(await repo.bestToday(t.db, day)).toBeNull();
    expect(await repo.topCatchers(t.db)).toHaveLength(0);
  });
});

describe('chat details', () => {
  it('!hug takes a display name with spaces', async () => {
    await enable('avatars');
    await fire(youtube('UC2', 'Bo Longer Name', 'hi'));
    await fire(youtube('UC1', 'Ann', '!hug @Bo Longer Name'));
    expect(h.overlay('avatars').find((m) => m.type === 'avatar.action')?.data).toMatchObject({
      action: 'hug',
      targetId: 'youtube:UC2',
    });
    expect((await t.db.select().from(avatarProfiles)).length).toBe(2);
  });

  it('!commands leaves out games that are off', async () => {
    await enable('avatars');
    // The reply is cut to one chat line, so keep the list short.
    const keep = `('!commands', '!jump', '!catch', '!drop')`;
    await t.db.execute(`UPDATE actions SET enabled = false WHERE name NOT IN ${keep}`);
    repo.invalidateActionCache();
    await fire(youtube('UC1', 'Ann', '!commands'));
    await t.db.execute('UPDATE actions SET enabled = true');
    expect(h.replies()).toEqual(['Commands: !commands, !jump']);
  });
});

describe('old rows', () => {
  it('are cleared after a week, keeping what the lists need', async () => {
    const { cleanupScreenRows } = await import('../src/games/screen-cleanup.js');
    const old = new Date(Date.now() - 8 * 86_400_000);
    const row = { kind: 'parachute', platform: 'twitch', userId: '1', username: 'a', seed: 1 };
    await t.db.insert(dropThrows).values([
      { ...row, score: 1, day: 'old', createdAt: old },
      { ...row, score: 2, day: 'new' },
    ]);
    await repo.spawnPokemon(t.db, { id: 1, name: 'Old' }, 30, old);
    await repo.spawnPokemon(t.db, { id: 2, name: 'New' }, 90);
    await cleanupScreenRows(t.db);
    expect((await t.db.select().from(dropThrows)).map((r) => r.day)).toEqual(['new']);
    expect((await repo.getLastSpawn(t.db))?.name).toBe('New');
    const left = await t.db.execute<{ n: string }>('SELECT count(*) AS n FROM catch_spawns');
    expect(Number(left.rows[0].n)).toBe(1);
  });

  it('has indexes for the cooldown and last-spawn lookups', async () => {
    const rows = await t.db.execute<{ indexname: string }>(
      `SELECT indexname FROM pg_indexes WHERE tablename IN ('drop_throws', 'catch_spawns')`,
    );
    expect(rows.rows.map((r) => r.indexname)).toEqual(
      expect.arrayContaining(['drop_throws_viewer_idx', 'catch_spawns_spawned_idx']),
    );
  });
});

describe('PokeAPI down', () => {
  it('is retried less and less often by the catch loop, and recovers', async () => {
    const { catchTick } = await import('../src/games/catch-game.js');
    await enable('catch', { autoSpawn: true, onlyWhileLive: false });
    let up = false;
    const listSpecies = vi.fn(async () => {
      if (!up) throw new Error('down');
      return [{ id: 1, name: 'Bulbasaur' }];
    });
    const deps = { db: t.db, publisher };
    const start = Date.now();
    const api = { listSpecies };
    for (let s = 0; s < 600; s += 5) {
      await catchTick(deps, api, new Date(start + s * 1000)).catch(() => {});
    }
    expect(listSpecies.mock.calls.length).toBeLessThan(8);
    up = true;
    await catchTick(deps, api, new Date(start + 1_300_000));
    expect((await repo.getOpenSpawn(t.db))?.name).toBe('Bulbasaur');
  });
});
