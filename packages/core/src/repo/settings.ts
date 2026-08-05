/**
 * Chat/event logging settings (opt-in) + currency label — both TTL-cached reads against the same
 * `integrations` row. Plugin registry listing lives here too (tiny, read-only, no natural home
 * elsewhere). Split out of what used to be one 924-line repo.ts — see this directory's own
 * index.ts (repo.ts) for the split rationale.
 */
import { type Database, integrations, platformAccounts, plugins } from '@streamtool/db';
import { and, eq } from 'drizzle-orm';

// --- Plugin registry listing (Phase 13 will own writes; core just reads for the Dashboard) ---

export async function listPlugins(db: Database) {
  return db.select().from(plugins);
}

// --- Chat/event logging settings (opt-in) ---
//
// Reuses the same `integrations` row (name = 'dashboard-settings') the Dashboard's Settings page
// already reads/writes for chatLoggingEnabled (see packages/dashboard/lib/settings-actions.ts) —
// there's no dedicated settings/config table in this schema, and `integrations` already exists
// specifically to hold a JSON config blob per named subsystem, so this piggybacks on that rather
// than inventing a new table. `variables` was the other candidate (see ENGINEERING_REVIEW's DB6
// note) but that table is a streamer-facing key/value store consumed by variable.get/set action
// steps — mixing operator-only settings into it would make both harder to reason about.
const SETTINGS_ROW_NAME = 'dashboard-settings';

// Flat rate every platform got before per-platform rates existed (scheduler.ts's watch-time
// loop) — owned here rather than scheduler.ts since it's now a settings *default*, not a
// scheduler constant, and settings.ts already can't import from scheduler.ts without an inverted
// dependency (scheduler.ts imports repo.ts, which re-exports this file). Still re-exported under
// its original name so index.ts/scheduler.ts/scheduler.test.ts don't all need updating to a new
// import path just because the value moved homes.
export const DEFAULT_POINTS_PER_TICK = 1;

// Unlike loadEnabledEventActions's cache (invalidated via a Redis broadcast on every write — see
// redis.ts), the Dashboard writes this row directly against Postgres via its own drizzle client
// (packages/dashboard/lib/settings-actions.ts), not through core's REST API — there is no write
// path here for core to hook an invalidation into. A short TTL is the simplest correct fix: still
// avoids a DB round trip on every single inbound event (the hottest path in the system), while
// bounding how stale a toggle flip can be to one refresh interval instead of "until this core
// process restarts."
const LOGGING_SETTINGS_TTL_MS = 10_000;
let cachedLoggingSettings: {
  chatLoggingEnabled: boolean;
  eventLoggingEnabled: boolean;
  retentionDays: number | undefined;
} | null = null;
let cachedLoggingSettingsAt = 0;

export async function getLoggingSettings(db: Database): Promise<{
  chatLoggingEnabled: boolean;
  eventLoggingEnabled: boolean;
  retentionDays: number | undefined;
}> {
  if (cachedLoggingSettings && Date.now() - cachedLoggingSettingsAt < LOGGING_SETTINGS_TTL_MS) {
    return cachedLoggingSettings;
  }
  const [row] = await db
    .select()
    .from(integrations)
    .where(eq(integrations.name, SETTINGS_ROW_NAME))
    .limit(1);
  const config = row?.config ?? {};
  const retentionDays =
    typeof config.retentionDays === 'number' && config.retentionDays > 0
      ? config.retentionDays
      : undefined;
  cachedLoggingSettings = {
    chatLoggingEnabled: config.chatLoggingEnabled === true,
    eventLoggingEnabled: config.eventLoggingEnabled === true,
    retentionDays,
  };
  cachedLoggingSettingsAt = Date.now();
  return cachedLoggingSettings;
}

// Same TTL-cached, same settings row — separate cache slot so a currency-label read doesn't
// force-refresh (or get force-refreshed by) the logging-settings cache above; they're written
// independently on the Settings page and have no reason to share a staleness window.
let cachedCurrencyLabel: string | null = null;
let cachedCurrencyLabelAt = 0;

/** Display name for the points/currency system (default "points") — read by every points.*
 * chat command (points.balance/give/leaderboard) so a streamer can rename their currency once on
 * the Settings page instead of it being hardcoded everywhere the balance gets mentioned in chat. */
export async function getCurrencyLabel(db: Database): Promise<string> {
  if (
    cachedCurrencyLabel !== null &&
    Date.now() - cachedCurrencyLabelAt < LOGGING_SETTINGS_TTL_MS
  ) {
    return cachedCurrencyLabel;
  }
  const [row] = await db
    .select()
    .from(integrations)
    .where(eq(integrations.name, SETTINGS_ROW_NAME))
    .limit(1);
  const config = row?.config ?? {};
  cachedCurrencyLabel =
    typeof config.currencyLabel === 'string' && config.currencyLabel.trim()
      ? config.currencyLabel.trim()
      : 'points';
  cachedCurrencyLabelAt = Date.now();
  return cachedCurrencyLabel;
}

// Same TTL-cached, same settings row — game.votekick's tunables. Defaults (5 votes / 60s window
// / 600s timeout) match #31's design doc, chosen so votekick works sensibly out of the box
// without a streamer needing to configure anything first.
let cachedVotekickSettings: {
  threshold: number;
  windowSeconds: number;
  timeoutSeconds: number;
} | null = null;
let cachedVotekickSettingsAt = 0;

export async function getVotekickSettings(db: Database): Promise<{
  threshold: number;
  windowSeconds: number;
  timeoutSeconds: number;
}> {
  if (cachedVotekickSettings && Date.now() - cachedVotekickSettingsAt < LOGGING_SETTINGS_TTL_MS) {
    return cachedVotekickSettings;
  }
  const [row] = await db
    .select()
    .from(integrations)
    .where(eq(integrations.name, SETTINGS_ROW_NAME))
    .limit(1);
  const config = row?.config ?? {};
  const threshold =
    typeof config.votekickThreshold === 'number' && config.votekickThreshold > 0
      ? config.votekickThreshold
      : 5;
  const windowSeconds =
    typeof config.votekickWindowMs === 'number' && config.votekickWindowMs > 0
      ? Math.round(config.votekickWindowMs / 1000)
      : 60;
  const timeoutSeconds =
    typeof config.votekickTimeoutSeconds === 'number' && config.votekickTimeoutSeconds > 0
      ? config.votekickTimeoutSeconds
      : 600;
  cachedVotekickSettings = { threshold, windowSeconds, timeoutSeconds };
  cachedVotekickSettingsAt = Date.now();
  return cachedVotekickSettings;
}

// Same TTL-cached, same settings row — per-platform watch-time accrual rates (points per
// WATCHTIME_TICK_MS tick, see scheduler.ts's startWatchTimeLoop). Any platform not present in
// the stored config falls back to DEFAULT_POINTS_PER_TICK, so an install that's never touched
// this setting behaves exactly as it did before per-platform rates existed.
let cachedWatchTimeRates: Record<string, number> | null = null;
let cachedWatchTimeRatesAt = 0;

export async function getWatchTimeRates(db: Database): Promise<Record<string, number>> {
  if (cachedWatchTimeRates && Date.now() - cachedWatchTimeRatesAt < LOGGING_SETTINGS_TTL_MS) {
    return cachedWatchTimeRates;
  }
  const [row] = await db
    .select()
    .from(integrations)
    .where(eq(integrations.name, SETTINGS_ROW_NAME))
    .limit(1);
  const config = row?.config ?? {};
  const raw = config.watchTimeRatesPerPlatform;
  const rates: Record<string, number> = {};
  if (raw && typeof raw === 'object') {
    for (const [platform, value] of Object.entries(raw as Record<string, unknown>)) {
      if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
        rates[platform] = value;
      }
    }
  }
  cachedWatchTimeRates = rates;
  cachedWatchTimeRatesAt = Date.now();
  return cachedWatchTimeRates;
}

/** The connected streamer's own username for a platform (platform_accounts, role='streamer') —
 * used by game.votekick to refuse a vote against the broadcaster. There's no persisted per-viewer
 * moderator list in this schema (userLevel is only known live, on that user's own chat event), so
 * this is the one DB-backed protection actually available; see games.ts's game.votekick comment. */
export async function getStreamerUsername(db: Database, platform: string): Promise<string | null> {
  const [row] = await db
    .select({ username: platformAccounts.username })
    .from(platformAccounts)
    .where(and(eq(platformAccounts.platform, platform), eq(platformAccounts.role, 'streamer')));
  return row?.username ?? null;
}

// --- Raffle + poll alias config (Tier 3 D1) ---

let cachedRafflePollSettings: {
  raffleEnterAliases: string[];
  pollVoteAliases: string[];
} | null = null;
let cachedRafflePollSettingsAt = 0;

export async function getRafflePollSettings(db: Database): Promise<{
  raffleEnterAliases: string[];
  pollVoteAliases: string[];
}> {
  if (
    cachedRafflePollSettings &&
    Date.now() - cachedRafflePollSettingsAt < LOGGING_SETTINGS_TTL_MS
  ) {
    return cachedRafflePollSettings;
  }
  const [row] = await db
    .select()
    .from(integrations)
    .where(eq(integrations.name, SETTINGS_ROW_NAME))
    .limit(1);
  const config = row?.config ?? {};
  const rawRaffle = config.raffleEnterAliases;
  const rawPoll = config.pollVoteAliases;
  cachedRafflePollSettings = {
    raffleEnterAliases: Array.isArray(rawRaffle) ? rawRaffle.map(String) : ['enter'],
    pollVoteAliases: Array.isArray(rawPoll) ? rawPoll.map(String) : ['vote'],
  };
  cachedRafflePollSettingsAt = Date.now();
  return cachedRafflePollSettings;
}

// --- Automod warning threshold (Tier 3 D3 expansion) ---
//
// Same TTL-cached, same settings row — how many times a viewer can trip a delete/timeout automod
// rule before the real action actually fires, vs. just getting a warning reply. Default 3, per
// this feature's design; see repo/automod.ts's recordAutomodWarning/clearAutomodWarnings for the
// Redis-backed per-user counter this threshold is compared against.
let cachedAutomodWarningSettings: { warningsAllowed: number } | null = null;
let cachedAutomodWarningSettingsAt = 0;

export async function getAutomodWarningSettings(
  db: Database,
): Promise<{ warningsAllowed: number }> {
  if (
    cachedAutomodWarningSettings &&
    Date.now() - cachedAutomodWarningSettingsAt < LOGGING_SETTINGS_TTL_MS
  ) {
    return cachedAutomodWarningSettings;
  }
  const [row] = await db
    .select()
    .from(integrations)
    .where(eq(integrations.name, SETTINGS_ROW_NAME))
    .limit(1);
  const config = row?.config ?? {};
  const warningsAllowed =
    typeof config.automodWarningsAllowed === 'number' && config.automodWarningsAllowed > 0
      ? config.automodWarningsAllowed
      : 3;
  cachedAutomodWarningSettings = { warningsAllowed };
  cachedAutomodWarningSettingsAt = Date.now();
  return cachedAutomodWarningSettings;
}
