/** The host's look, kept in memory because every overlay page starts with it. */
import { type Database, loadTheme } from '@streamtool/db';
import { DEFAULT_THEME, type Theme } from '@streamtool/shared/theme';

let theme: Theme = DEFAULT_THEME;

export const currentTheme = () => theme;

/** At startup and after every change. */
export async function refreshTheme(db: Database): Promise<void> {
  theme = await loadTheme(db);
}
