/** The stored source positions against a real Postgres: they outlive the service. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startTestDatabase, type TestDatabase } from '../../db/test/testcontainer.js';
import { restoreStore } from '../src/integrations/obs-toy-store.js';

describe('obs toy restore store', () => {
  let testDb: TestDatabase;
  beforeAll(async () => {
    testDb = await startTestDatabase();
  }, 90_000);
  afterAll(async () => {
    await testDb.stop();
  });

  it('keeps the first position stored for a source until it is cleared', async () => {
    const target = { sceneName: 'Live', sourceName: 'Cam' };
    const transform = { alignment: 5, positionX: 100.5, positionY: 50, rotation: 0 };
    await restoreStore(testDb.db).save({ ...target, transform });
    await restoreStore(testDb.db).save({ ...target, transform: { ...transform, rotation: 90 } });

    // A new store, as after a restart.
    const store = restoreStore(testDb.db);
    expect(await store.load(target)).toEqual(transform);
    expect(await store.list()).toEqual([{ ...target, transform }]);
    await store.clear(target);
    expect(await store.load(target)).toBeNull();
  });
});
