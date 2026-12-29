import { parseTheme, type Theme } from '@streamtool/shared/theme';
import { eq } from 'drizzle-orm';
import type { Database } from './client.js';
import { overlaySettings } from './schema.js';

/** The row the dashboard's "Your look" page saves to, next to the overlays' own settings. */
export const THEME_SETTINGS = 'theme';

export async function loadTheme(db: Database): Promise<Theme> {
  const [row] = await db
    .select({ settings: overlaySettings.settings })
    .from(overlaySettings)
    .where(eq(overlaySettings.overlay, THEME_SETTINGS));
  return parseTheme(row?.settings);
}
