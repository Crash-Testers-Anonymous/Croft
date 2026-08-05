/**
 * Auto-moderation rule engine (Tier 3 D3). One table, `automod_rules`, covers all three rule
 * types (word/symbol_spam/color_spam) — see schema.ts's own comment on why. This module owns
 * CRUD plus a short-TTL cache of the enabled-rule list, since evaluating rules runs on every
 * single chat.message (the hottest event type in the system) and a Postgres round trip per
 * message would be wasteful — same TTL-cache convention as repo/settings.ts's
 * getLoggingSettings/getVotekickSettings, invalidated the same "just wait out the TTL" way (no
 * dedicated invalidation hook, since writes here come from either the dashboard's own Drizzle
 * client or `!automod` chat commands in-process — both infrequent, unlike the read side).
 */
import { automodRules, type Database } from '@streamtool/db';
import type { UserLevel } from '@streamtool/shared';
import { eq } from 'drizzle-orm';
import type { Redis } from 'ioredis';

export type AutomodRuleType =
  | 'word'
  | 'symbol_spam'
  | 'color_spam'
  | 'caps_spam'
  | 'longmessage'
  | 'repeated_chars'
  | 'emote_spam';
export type AutomodAction = 'warn' | 'delete' | 'timeout';

export interface AutomodRule {
  id: number;
  name: string;
  ruleType: AutomodRuleType;
  pattern: string | null;
  threshold: number | null;
  minLength: number | null;
  action: AutomodAction;
  timeoutSeconds: number;
  exemptAtLevel: UserLevel;
  enabled: boolean;
}

function toRule(row: typeof automodRules.$inferSelect): AutomodRule {
  return {
    id: row.id,
    name: row.name,
    ruleType: row.ruleType as AutomodRuleType,
    pattern: row.pattern,
    threshold: row.threshold,
    minLength: row.minLength,
    action: row.action as AutomodAction,
    timeoutSeconds: row.timeoutSeconds,
    exemptAtLevel: row.exemptAtLevel as UserLevel,
    enabled: row.enabled,
  };
}

export async function listAutomodRules(db: Database): Promise<AutomodRule[]> {
  const rows = await db.select().from(automodRules).orderBy(automodRules.id);
  return rows.map(toRule);
}

export interface CreateAutomodRuleInput {
  name: string;
  ruleType: AutomodRuleType;
  pattern?: string | null;
  threshold?: number | null;
  minLength?: number | null;
  action?: AutomodAction;
  timeoutSeconds?: number;
  exemptAtLevel?: UserLevel;
}

export async function createAutomodRule(
  db: Database,
  input: CreateAutomodRuleInput,
): Promise<AutomodRule> {
  const [row] = await db
    .insert(automodRules)
    .values({
      name: input.name,
      ruleType: input.ruleType,
      pattern: input.pattern ?? null,
      threshold: input.threshold ?? null,
      minLength: input.minLength ?? null,
      action: input.action ?? 'warn',
      timeoutSeconds: input.timeoutSeconds ?? 600,
      exemptAtLevel: input.exemptAtLevel ?? 'moderator',
    })
    .returning();
  invalidateAutomodRulesCache();
  return toRule(row);
}

export async function updateAutomodRule(
  db: Database,
  id: number,
  patch: Partial<CreateAutomodRuleInput & { enabled: boolean }>,
): Promise<AutomodRule | null> {
  const [row] = await db.update(automodRules).set(patch).where(eq(automodRules.id, id)).returning();
  invalidateAutomodRulesCache();
  return row ? toRule(row) : null;
}

export async function deleteAutomodRule(db: Database, id: number): Promise<boolean> {
  const [row] = await db.delete(automodRules).where(eq(automodRules.id, id)).returning();
  invalidateAutomodRulesCache();
  return Boolean(row);
}

export async function setAutomodRuleEnabled(
  db: Database,
  id: number,
  enabled: boolean,
): Promise<AutomodRule | null> {
  return updateAutomodRule(db, id, { enabled });
}

export async function getAutomodRuleByName(
  db: Database,
  name: string,
): Promise<AutomodRule | null> {
  const [row] = await db.select().from(automodRules).where(eq(automodRules.name, name)).limit(1);
  return row ? toRule(row) : null;
}

// --- Hot-path read cache — see this module's own top comment for why ---

const RULES_CACHE_TTL_MS = 10_000;
let cachedEnabledRules: AutomodRule[] | null = null;
let cachedEnabledRulesAt = 0;

/** Called by every `!automod` mutation and by the dashboard's own server actions (via
 * `updateAutomodRule`/`createAutomodRule`/`deleteAutomodRule` above) — this only clears the
 * module-local cache in THIS process; a separate core replica (if this ever runs >1, which it
 * currently can't per Helm's guardSingleReplica) would still serve its own stale cache for up to
 * RULES_CACHE_TTL_MS, same acknowledged tradeoff as every other TTL-cached settings read in this
 * codebase. */
export function invalidateAutomodRulesCache(): void {
  cachedEnabledRules = null;
  cachedEnabledRulesAt = 0;
}

export async function getEnabledAutomodRules(db: Database): Promise<AutomodRule[]> {
  if (cachedEnabledRules && Date.now() - cachedEnabledRulesAt < RULES_CACHE_TTL_MS) {
    return cachedEnabledRules;
  }
  const all = await listAutomodRules(db);
  cachedEnabledRules = all.filter((r) => r.enabled);
  cachedEnabledRulesAt = Date.now();
  return cachedEnabledRules;
}

// --- Warning tracking (cross-cutting: applies to every rule type's delete/timeout action) ---
//
// Redis-backed, same "short-lived, doesn't need to survive a restart" reasoning as
// game-state.ts's duel/votekick state — a user's warning count decays after 1 hour of no new
// trips, so this is TTL'd Redis state rather than a DB table.

const WARNING_KEY_PREFIX = 'automod:warnings:';
const WARNING_TTL_SECONDS = 3600;

function warningKey(platform: string, userId: string): string {
  return `${WARNING_KEY_PREFIX}${platform}:${userId}`;
}

/** Increments this user's warning count (creating it with a fresh 1-hour TTL if absent, or
 * refreshing the TTL if it already existed) and returns the new count. Called by automod.check
 * whenever a rule with a delete/timeout action trips but the user hasn't yet hit
 * getAutomodWarningSettings's configured threshold — see that action step for how the count
 * gates between "just warn" and "actually take the configured action." */
export async function recordAutomodWarning(
  redis: Redis,
  platform: string,
  userId: string,
): Promise<number> {
  const key = warningKey(platform, userId);
  const results = await redis.multi().incr(key).expire(key, WARNING_TTL_SECONDS).exec();
  const count = results?.[0]?.[1];
  return typeof count === 'number' ? count : Number(count) || 0;
}

/** Resets a user's warning count back to 0 after the real (delete/timeout) action has fired, so
 * their next rule trip starts a fresh warning cycle rather than immediately re-triggering the
 * real action again. */
export async function clearAutomodWarnings(
  redis: Redis,
  platform: string,
  userId: string,
): Promise<void> {
  await redis.del(warningKey(platform, userId));
}
