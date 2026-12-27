import { type AnyColumn, type SQL, sql } from 'drizzle-orm';
import { screenBlocks } from './schema.js';

/** WHERE clause leaving out viewers who are hidden from the screen games right now. */
export function notHidden(
  viewer: { platform: AnyColumn; userId: AnyColumn; username: AnyColumn },
  now = new Date(),
): SQL {
  return sql`NOT EXISTS (
    SELECT 1 FROM ${screenBlocks}
    WHERE ${screenBlocks.platform} = ${viewer.platform}
      AND ${screenBlocks.viewer} IN (${viewer.userId}, lower(${viewer.username}))
      AND (${screenBlocks.until} IS NULL OR ${screenBlocks.until} > ${now.toISOString()})
  )`;
}
