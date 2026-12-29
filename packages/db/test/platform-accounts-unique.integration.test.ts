/** One row per platform and role: saving an account again updates it, and never adds a second. */
import { readFileSync } from 'node:fs';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { platformAccounts } from '../src/schema.js';
import { startTestDatabase, type TestDatabase } from './testcontainer.js';

let testDb: TestDatabase;
beforeAll(async () => {
  testDb = await startTestDatabase();
}, 60_000);
afterAll(() => testDb.stop());

const save = (username: string) =>
  testDb.db
    .insert(platformAccounts)
    .values({ platform: 'twitch', role: 'bot', username })
    .onConflictDoUpdate({
      target: [platformAccounts.platform, platformAccounts.role],
      set: { username },
    });

it('keeps one row when the same account is saved many times at once', async () => {
  await Promise.all(['a', 'b', 'c', 'd'].map(save));
  await save('last');
  const rows = await testDb.db.select().from(platformAccounts);
  expect(rows.map((r) => r.username)).toEqual(['last']);
});

it('the migration keeps the newest of two existing rows', async () => {
  const { db } = testDb;
  await db.delete(platformAccounts);
  await db.execute(sql`DROP INDEX platform_accounts_platform_role_idx`);
  await db.insert(platformAccounts).values([
    { platform: 'twitch', role: 'streamer', username: 'other', updatedAt: new Date(1) },
    { platform: 'twitch', role: 'bot', username: 'new', updatedAt: new Date(2000) },
    { platform: 'twitch', role: 'bot', username: 'old', updatedAt: new Date(1000) },
  ]);
  const file = new URL('../drizzle/0046_icy_ezekiel_stane.sql', import.meta.url);
  for (const part of readFileSync(file, 'utf8').split('--> statement-breakpoint')) {
    await db.execute(sql.raw(part));
  }
  const rows = await db.select().from(platformAccounts);
  expect(rows.map((r) => r.username).sort()).toEqual(['new', 'other']);
});
