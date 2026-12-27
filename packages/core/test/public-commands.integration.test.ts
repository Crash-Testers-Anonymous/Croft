/** What public-api tells strangers about commands, from the real seeded triggers. */
import { actions } from '@streamtool/db';
import { inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startTestDatabase, type TestDatabase } from '../../db/test/testcontainer.js';
import { listCommands, publicCommands } from '../src/commands.js';

describe('public commands (real Postgres, real migrations)', () => {
  let t: TestDatabase;
  beforeAll(async () => {
    t = await startTestDatabase();
  }, 90_000);
  afterAll(async () => {
    await t.stop();
  });
  const words = async () => (await publicCommands(t.db)).map((c) => c.command);

  it('leaves out the seeded commands that are switched off', async () => {
    const off = (await listCommands(t.db)).filter((c) => !c.enabled).map((c) => c.command);
    expect(off).toEqual(expect.arrayContaining(['panic', 'pausefx', 'highlight', 'effect']));
    expect((await words()).filter((w) => off.includes(w))).toEqual([]);
  });

  it('never shows the moderator commands, also when switched on', async () => {
    await t.db.update(actions).set({ enabled: true });
    const shown = await words();
    for (const word of ['panic', 'pausefx', 'highlight']) expect(shown).not.toContain(word);
    for (const word of ['effect', 'ask', 'quote']) expect(shown).toContain(word);
    const forMods = (await listCommands(t.db)).filter(
      (c) => c.userLevel === 'moderator' || c.userLevel === 'broadcaster',
    );
    expect(forMods.length).toBeGreaterThan(5);
    expect(shown.filter((w) => forMods.some((c) => c.command === w))).toEqual([]);
  });

  it('leaves out a game that is off', async () => {
    const [game] = await t.db
      .select()
      .from(actions)
      .where(inArray(actions.name, ['!catch']));
    expect(game.enabled).toBe(true);
    expect(await words()).not.toContain('catch');
  });
});
