/** Where screen toys keep the position of a source they moved, so it survives a restart. */
import { type Database, obsToyRestores } from '@streamtool/db';
import { and, eq } from 'drizzle-orm';
import type { RestoreStore, SourceTarget } from './obs-toys.js';

export function restoreStore(db: Database): RestoreStore {
  const at = (t: SourceTarget) =>
    and(eq(obsToyRestores.sceneName, t.sceneName), eq(obsToyRestores.sourceName, t.sourceName));
  return {
    async load(target) {
      const [row] = await db.select().from(obsToyRestores).where(at(target));
      return row?.transform ?? null;
    },
    async save(row) {
      // The first one stored is the real position, so it is never overwritten.
      await db.insert(obsToyRestores).values(row).onConflictDoNothing();
    },
    async clear(target) {
      await db.delete(obsToyRestores).where(at(target));
    },
    async list() {
      return db.select().from(obsToyRestores);
    },
  };
}
