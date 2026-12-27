/** The starter commands the chat features' migration seeds, run against a real Postgres. */
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { actionSteps, actions, triggers } from '@streamtool/db';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startTestDatabase, type TestDatabase } from '../../db/test/testcontainer.js';

const folder = fileURLToPath(new URL('../../db/drizzle/', import.meta.url));
const seed = readdirSync(folder)
  .filter((f) => f.endsWith('.sql'))
  .map((f) => readFileSync(`${folder}${f}`, 'utf8'))
  .flatMap((text) => text.split('--> statement-breakpoint'))
  .find((block) => block.includes("'qna.ask'")) as string;

const commandTree = (kind: string, pattern: string) => ({
  kind: 'and' as const,
  children: [
    { kind: 'clause' as const, clause: { kind: 'eventType', values: ['chat.command'] } },
    { kind: 'clause' as const, clause: { kind, field: 'command', pattern } },
  ],
});

describe('chat feature starter commands', () => {
  let testDb: TestDatabase;
  beforeAll(async () => {
    testDb = await startTestDatabase();
  }, 90_000);
  afterAll(async () => {
    await testDb.stop();
  });
  beforeEach(async () => {
    await testDb.reset();
  });

  const run = () => testDb.db.execute(sql.raw(seed));
  const names = async () =>
    (await testDb.db.select().from(actions)).map((a) => [a.name, a.enabled]).sort();

  const own = async (name: string, kind: string, pattern: string) => {
    const [action] = await testDb.db.insert(actions).values({ name }).returning();
    await testDb.db.insert(triggers).values({
      actionId: action.id,
      triggerType: 'event',
      conditionTree: commandTree(kind, pattern),
    });
  };

  it('seeds !highlight, !ask and !pixel switched off', async () => {
    await run();
    expect(await names()).toEqual([
      ['!ask', false],
      ['!highlight', false],
      ['!pixel', false],
    ]);
    expect(await testDb.db.select().from(actionSteps)).toHaveLength(3);
  });

  it('leaves a command alone that a trigger already answers to, whatever its case or name', async () => {
    await own('Show it off', 'keyword', 'HighLight');
    await own('Questions', 'regex', '^(ask|frage)$');
    await own('!Pixel', 'keyword', 'art');
    await run();
    expect(await names()).toEqual([
      ['!Pixel', true],
      ['Questions', true],
      ['Show it off', true],
    ]);
  });

  it('is not stopped by a stored pattern Postgres cannot read', async () => {
    await own('Broken', 'regex', '(?<name>x');
    await run();
    expect(await names()).toHaveLength(4);
  });
});
