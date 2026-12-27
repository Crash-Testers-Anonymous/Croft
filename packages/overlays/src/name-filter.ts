/** Viewer names that may not be shown on screen: any that contain a blocked automod word. */
import { automodRules, type Database } from '@streamtool/db';
import { and, eq } from 'drizzle-orm';

export async function blockedWords(db: Database): Promise<string[]> {
  const rows = await db
    .select({ pattern: automodRules.pattern })
    .from(automodRules)
    .where(and(eq(automodRules.enabled, true), eq(automodRules.ruleType, 'word')));
  return rows.flatMap((r) => (r.pattern ? [r.pattern.toLowerCase()] : []));
}

export function isBlockedName(words: string[], ...names: string[]): boolean {
  return names.some((name) => {
    const lower = name.toLowerCase();
    return words.some((word) => lower.includes(word));
  });
}
