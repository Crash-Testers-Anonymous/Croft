/** Dashboard settings are written key by key (STREAM-20), against real Postgres. */
import { schema } from '@streamtool/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startTestDatabase, type TestDatabase } from '../../db/test/testcontainer.js';
import { addCroftBroadcasts, setShortsBroadcastId } from '../src/repo.js';

describe('youtube settings writes (real Postgres)', () => {
  let testDb: TestDatabase;

  beforeAll(async () => {
    testDb = await startTestDatabase();
  }, 120_000);
  afterAll(async () => {
    await testDb.stop();
  });

  it('keeps the other keys, also when two writes overlap', async () => {
    await testDb.db
      .insert(schema.integrations)
      .values({ name: 'dashboard-settings', enabled: true, config: { timeZone: 'UTC' } });
    await Promise.all([
      setShortsBroadcastId(testDb.db, 'v1'),
      addCroftBroadcasts(testDb.db, [{ id: 'b1', vertical: false }]),
    ]);
    const [row] = await testDb.db.select().from(schema.integrations);
    expect(row?.config).toEqual({
      timeZone: 'UTC',
      youtubeShortsBroadcastId: 'v1',
      youtubeCroftBroadcasts: [{ id: 'b1', vertical: false }],
    });
  });
});
