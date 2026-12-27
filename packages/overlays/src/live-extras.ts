/** Data some overlays get along with their settings, on connect and after every change. */
import type { Database } from '@streamtool/db';
import { liveVariants } from './alert-variants.js';

export const LIVE_EXTRAS: Record<string, (db: Database) => Promise<Record<string, unknown>>> = {
  'alert-box': async (db) => ({ variants: await liveVariants(db) }),
};
