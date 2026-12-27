import { schema } from '@streamtool/db';
import { eq } from 'drizzle-orm';
import { db } from '@/lib/db';

export async function nowPlayingRow() {
  const [row] = await db()
    .select()
    .from(schema.nowPlayingConfig)
    .where(eq(schema.nowPlayingConfig.id, 1));
  return row;
}

export async function saveNowPlayingRow(patch: {
  settings?: Record<string, unknown>;
  spotifyRefreshToken?: string | null;
}) {
  const row = await nowPlayingRow();
  const values = {
    settings: patch.settings ?? row?.settings ?? {},
    spotifyRefreshToken:
      patch.spotifyRefreshToken === undefined
        ? (row?.spotifyRefreshToken ?? null)
        : patch.spotifyRefreshToken,
    updatedAt: new Date(),
  };
  await db()
    .insert(schema.nowPlayingConfig)
    .values({ id: 1, ...values })
    .onConflictDoUpdate({ target: schema.nowPlayingConfig.id, set: values });
}
