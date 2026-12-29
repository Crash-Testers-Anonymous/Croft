/** The screen games and the points games on one install, starting from the real migrations. */
import { actionRuns, actions, events, triggers } from '@streamtool/db';
import { STARTER_COMMANDS, type StreamEvent } from '@streamtool/shared';
import { eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { startTestDatabase, type TestDatabase } from '../../db/test/testcontainer.js';
import { deriveCommandInfo } from '../src/commands.js';
import { RunStore } from '../src/engine/runs.js';
import { handleInboundEvent } from '../src/executor.js';
import { isBlocked } from '../src/games/common.js';
import { saveSettings } from '../src/games/control.js';
import { invalidateActionCache } from '../src/repo/actions.js';
import { setScreenSettings } from '../src/repo/screen.js';
import * as repo from '../src/repo.js';
import { harness } from './screen-steps.js';

const SCREEN = ['catch', 'pokedex', 'drop', 'plinko', 'jump', 'dance', 'hug', 'hugs', 'outfit'];
const POINTS = ['spin', 'boss', 'attack', 'heist', 'slots', 'fish', 'trivia', 'guess'];

describe('both sets of games together (real Postgres)', () => {
  let t: TestDatabase;
  let h: ReturnType<typeof harness>;
  beforeAll(async () => {
    t = await startTestDatabase();
    h = harness(t);
  }, 60_000);
  afterAll(async () => {
    await t.stop();
  });

  it('seeds each command word once, for every starter command of both', async () => {
    const words = (await t.db.select().from(triggers))
      .map((row) => deriveCommandInfo({ id: 0, name: '', enabled: true, description: null }, row))
      .flatMap((info) => (info?.command ? [info.command] : []));
    expect(words.filter((w, i) => words.indexOf(w) !== i)).toEqual([]);
    expect([...SCREEN, ...POINTS].filter((w) => !words.includes(w))).toEqual([]);
    expect([...SCREEN, ...POINTS].filter((w) => !(w in STARTER_COMMANDS))).toEqual([]);
  });

  it('seeds the game effects commands, switched off', async () => {
    const found = await t.db
      .select({ name: actions.name, enabled: actions.enabled, tree: triggers.conditionTree })
      .from(actions)
      .innerJoin(triggers, eq(triggers.actionId, actions.id))
      .where(inArray(actions.name, ['!effect', '!pausefx']))
      .orderBy(actions.name);
    expect(found.map((f) => [f.name, f.enabled])).toEqual([
      ['!effect', false],
      ['!pausefx', false],
    ]);
    expect(JSON.stringify(found[0].tree)).not.toContain('userLevel');
    expect(JSON.stringify(found[1].tree)).toContain('"min":"moderator"');
  });

  const listed = async () => {
    h.sent.length = 0;
    await h.run('chat.help');
    return h.replies()[0].replace('Commands: ', '').split(', ');
  };

  it('lists a game in !commands only while it is on', async () => {
    const before = await listed();
    for (const word of [...SCREEN, ...POINTS]) expect(before).not.toContain(`!${word}`);

    await setScreenSettings(t.db, 'catch', { enabled: true });
    await saveSettings({ db: t.db, publisher: h.publisher }, 'slots', { enabled: true });
    const after = await listed();
    expect(after.filter((c) => !before.includes(c)).sort()).toEqual([
      '!catch',
      '!pokedex',
      '!slots',
    ]);
  });

  it('keeps the chat-presence action out of the run history', async () => {
    invalidateActionCache();
    const deps = {
      db: t.db,
      publisher: Object.assign(h.publisher, { set: async () => 'OK' }),
      runs: new RunStore(t.db),
    };
    const event = {
      id: 'chat-1',
      timestamp: new Date().toISOString(),
      platform: 'twitch',
      type: 'chat.message',
      source: { userId: 'u1', username: 'viewer1', displayName: 'Viewer1' },
      data: { text: 'just talking' },
    } as StreamEvent;
    await setScreenSettings(t.db, 'avatars', { enabled: true });
    h.sent.length = 0;
    await handleInboundEvent(event, await repo.loadEnabledEventActions(t.db), deps);
    // Newcomers walk in together, a moment after their event was handled.
    await vi.waitFor(() =>
      expect(h.overlay('avatars').map((e) => e.type)).toEqual(['avatar.seen']),
    );
    expect(await t.db.select().from(actionRuns)).toEqual([]);
  });

  it('reads bans, timeouts and unbans the same way for the raffle wheel', async () => {
    const now = new Date();
    const viewer = { platform: 'twitch', userId: 'troll' };
    const log = (type: string, data: Record<string, unknown>, secondsAgo: number) =>
      t.db.insert(events).values({
        platform: 'twitch',
        type,
        sourceUserId: 'troll',
        data,
        createdAt: new Date(now.getTime() - secondsAgo * 1000),
      });
    await log('timeout', { durationSeconds: 60 }, 300);
    expect(await isBlocked(t.db, viewer, now)).toBe(false);
    await log('timeout', { durationSeconds: 600 }, 200);
    expect(await isBlocked(t.db, viewer, now)).toBe(true);
    await log('ban', {}, 100);
    expect(await isBlocked(t.db, viewer, now)).toBe(true);
    await log('unban', {}, 50);
    expect(await isBlocked(t.db, viewer, now)).toBe(false);
  });
});
