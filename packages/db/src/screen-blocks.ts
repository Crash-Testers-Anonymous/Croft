import { type AnyColumn, type SQL, sql } from 'drizzle-orm';
import { screenBlocks } from './schema.js';

type ViewerColumns = { platform: AnyColumn; userId: AnyColumn; username: AnyColumn };

/** WHERE clause leaving out viewers somebody removed by hand on the dashboard. */
export function notRemoved(viewer: ViewerColumns): SQL {
  return sql`NOT EXISTS (
    SELECT 1 FROM ${screenBlocks}
    WHERE ${screenBlocks.platform} = ${viewer.platform} AND ${screenBlocks.source} = 'manual'
      AND ${screenBlocks.viewer} IN (${viewer.userId}, lower(${viewer.username}))
  )`;
}

/** WHERE clause leaving out viewers who are hidden from the screen right now. */
export function notHidden(viewer: ViewerColumns, now = new Date()): SQL {
  return sql`NOT EXISTS (
    SELECT 1 FROM ${screenBlocks}
    WHERE ${screenBlocks.platform} = ${viewer.platform}
      AND ${screenBlocks.viewer} IN (${viewer.userId}, lower(${viewer.username}))
      AND (${screenBlocks.until} IS NULL OR ${screenBlocks.until} > ${now.toISOString()})
  )`;
}
