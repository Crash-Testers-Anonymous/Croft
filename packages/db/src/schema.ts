/**
 * SINGLE-TENANT BY DESIGN. One install serves exactly one broadcaster — self-hosted, one streamer
 * running every connected platform as a single deployment, not a multi-tenant SaaS. There is
 * deliberately no channel_id/tenant_id column on any table below: uniqueness is global (e.g.
 * loyalty_points(platform, user_id), counters.name), config tables are literal id=1 singletons,
 * users has a partial unique index enforcing at most one `owner`, and every repo query is
 * unscoped. This is a validated design decision (H2 in the engineering review of 2026-08-07),
 * not an oversight — do not add per-tenant scoping without an explicit product decision. A
 * schema that partially carries a channel_id would be strictly worse than this: it would imply
 * an isolation guarantee the query layer doesn't actually enforce, which is how tenant-leak bugs
 * happen. There is no such ambiguity here.
 */
import { sql } from 'drizzle-orm';
import {
  bigint,
  bigserial,
  boolean,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  real,
  serial,
  text,
  timestamp,
  uniqueIndex,
  varchar,
} from 'drizzle-orm/pg-core';

// --- Dashboard auth ---

/**
 * Dashboard login identities — separate from platform_accounts, which holds
 * the bot/streamer's own platform connections. A user row can have a local
 * password and/or any combination of the three SSO identities; all are
 * optional and simultaneous per Phase 10's auth spec.
 */
export const users = pgTable('users', {
  id: serial('id').primaryKey(),
  username: varchar('username', { length: 255 }).notNull().unique(),
  passwordHash: text('password_hash'),
  twitchUserId: varchar('twitch_user_id', { length: 255 }).unique(),
  youtubeUserId: varchar('youtube_user_id', { length: 255 }).unique(),
  oidcSub: varchar('oidc_sub', { length: 255 }).unique(),
  // 'owner' | 'editor' | 'mod' | 'viewer' | 'noaccess' — see packages/dashboard/lib/authz.ts for
  // the authoritative Role type and per-page enforcement. At most one 'owner' row is enforced by
  // a partial unique index (see the users_single_owner_idx migration), not just app logic.
  role: varchar('role', { length: 16 }).notNull().default('noaccess'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

// --- Actions / triggers / action steps (Phase 2) ---

export const actions = pgTable('actions', {
  id: serial('id').primaryKey(),
  name: varchar('name', { length: 255 }).notNull(),
  enabled: boolean('enabled').default(true).notNull(),
  /** Streamer-authored plain-text note on what this action/command does. Per-action (not
   * per-trigger) since an action can have multiple triggers but the description describes the
   * action's purpose as a whole — e.g. the Commands page shows this next to the derived command
   * name. No markdown/rich text — see packages/core/src/commands.ts. */
  description: text('description'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

/** trigger_type: 'event' | 'timer'. condition_tree is a nested AND/OR JSON tree for event triggers. */
export const triggers = pgTable(
  'triggers',
  {
    id: serial('id').primaryKey(),
    actionId: integer('action_id')
      .references(() => actions.id, { onDelete: 'cascade' })
      .notNull(),
    triggerType: varchar('trigger_type', { length: 32 }).notNull().default('event'),
    conditionTree: jsonb('condition_tree').$type<Record<string, unknown>>(),
    cooldownMs: integer('cooldown_ms').default(0).notNull(),
    cooldownScope: varchar('cooldown_scope', { length: 16 }).default('global').notNull(), // 'global' | 'per-user'
    channelPointCost: integer('channel_point_cost'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index('triggers_action_idx').on(t.actionId)],
);

export const actionSteps = pgTable(
  'action_steps',
  {
    id: serial('id').primaryKey(),
    actionId: integer('action_id')
      .references(() => actions.id, { onDelete: 'cascade' })
      .notNull(),
    position: integer('position').notNull(),
    stepType: varchar('step_type', { length: 64 }).notNull(),
    params: jsonb('params').$type<Record<string, unknown>>().default({}).notNull(),
  },
  (t) => [index('action_steps_action_idx').on(t.actionId)],
);

/** Backing table for Phase 2's scheduled/timer trigger type. */
export const scheduledTriggers = pgTable(
  'scheduled_triggers',
  {
    id: serial('id').primaryKey(),
    actionId: integer('action_id')
      .references(() => actions.id, { onDelete: 'cascade' })
      .notNull(),
    intervalMs: integer('interval_ms'),
    cronExpr: varchar('cron_expr', { length: 128 }),
    lastRunAt: timestamp('last_run_at', { withTimezone: true }),
    enabled: boolean('enabled').default(true).notNull(),
  },
  (t) => [uniqueIndex('scheduled_triggers_action_idx').on(t.actionId)],
);

// --- Variables ---

export const variables = pgTable(
  'variables',
  {
    id: serial('id').primaryKey(),
    scope: varchar('scope', { length: 16 }).notNull(), // 'global' | 'user'
    key: varchar('key', { length: 255 }).notNull(),
    userId: varchar('user_id', { length: 255 }),
    value: jsonb('value'),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [uniqueIndex('variables_scope_key_user_idx').on(t.scope, t.key, t.userId)],
);

// --- Counters (deaths, wins, or anything else a streamer wants to track) ---

export const counters = pgTable('counters', {
  id: serial('id').primaryKey(),
  name: varchar('name', { length: 100 }).notNull().unique(),
  // When true, each distinct current-game value gets its own running total (via counterValues'
  // scopeKey below) instead of one number that persists across every game the streamer plays.
  resetOnGameChange: boolean('reset_on_game_change').default(false).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

export const counterValues = pgTable(
  'counter_values',
  {
    id: serial('id').primaryKey(),
    counterId: integer('counter_id')
      .notNull()
      .references(() => counters.id, { onDelete: 'cascade' }),
    // 'global' for a counter with resetOnGameChange=false, or `game:<name>` — never null, so
    // (unlike variables.userId) this unique index conflicts correctly on every write; see
    // repo.ts's adjustCounter for why that distinction matters.
    scopeKey: varchar('scope_key', { length: 255 }).notNull().default('global'),
    value: integer('value').default(0).notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [uniqueIndex('counter_values_counter_scope_idx').on(t.counterId, t.scopeKey)],
);

// --- Chat log (opt-in) ---

export const chatMessages = pgTable(
  'chat_messages',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    platform: varchar('platform', { length: 32 }).notNull(),
    sessionId: integer('session_id'),
    userId: varchar('user_id', { length: 255 }).notNull(),
    username: varchar('username', { length: 255 }).notNull(),
    displayName: varchar('display_name', { length: 255 }),
    content: text('content').notNull(),
    timestamp: timestamp('timestamp', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index('chat_messages_session_idx').on(t.sessionId),
    // The retention prune (repo/logs.ts's pruneInBatches, wired in scheduler.ts) filters on
    // exactly this column and nothing else did — a live EXPLAIN (ANALYZE, BUFFERS) showed a full
    // sequential scan on every prune batch (C5 in the engineering review). The sibling `events`
    // table has always had events_created_idx for the same access pattern; chat_messages was
    // simply missed.
    index('chat_messages_timestamp_idx').on(t.timestamp),
  ],
);

export const streamSessions = pgTable('stream_sessions', {
  id: serial('id').primaryKey(),
  platform: varchar('platform', { length: 32 }).notNull(),
  startedAt: timestamp('started_at', { withTimezone: true }).defaultNow().notNull(),
  endedAt: timestamp('ended_at', { withTimezone: true }),
  peakViewers: integer('peak_viewers').default(0),
  /** Refreshed by the connector while it sees the channel live; see stream-heartbeat.ts. */
  lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).defaultNow().notNull(),
});

// --- Event log (subs, raids, donations, predictions, etc.) ---

export const events = pgTable(
  'events',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    platform: varchar('platform', { length: 32 }).notNull(),
    type: varchar('type', { length: 64 }).notNull(),
    sourceUserId: varchar('source_user_id', { length: 255 }),
    sourceUsername: varchar('source_username', { length: 255 }),
    data: jsonb('data').$type<Record<string, unknown>>(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index('events_created_idx').on(t.createdAt),
    // The dashboard's home feed (packages/dashboard/lib/home-feed-data.ts) and overview stats
    // both filter by a set of `type`s AND order/bound by `createdAt` in the same query — a
    // composite (type, createdAt) index lets Postgres satisfy "type IN (...) ORDER BY createdAt
    // DESC LIMIT N" as a single index scan instead of a type-only lookup followed by a sort.
    // Column order matters here: type first since every relevant query filters on it (an
    // equality/IN predicate), createdAt second so its DESC ordering is usable directly by the
    // planner without an extra sort step. This composite index also serves any type-only query as
    // a prefix (same as a standalone index on `type` alone would), which is why the standalone
    // events_type_idx that used to sit alongside this one was dropped (C5 in the engineering
    // review) — it was pure redundant write/storage overhead.
    index('events_type_created_idx').on(t.type, t.createdAt),
  ],
);

// --- Overlays (Phase 7) ---

export const overlays = pgTable('overlays', {
  id: serial('id').primaryKey(),
  name: varchar('name', { length: 255 }).notNull().unique(),
  type: varchar('type', { length: 16 }).notNull(), // 'builtin' | 'user'
  filePath: text('file_path').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

/**
 * Running totals for the tip-cup/support-meter overlay, keyed by a period key
 * derived from tipCupConfig.resetPeriod (e.g. 'session', 'daily:2026-08-03',
 * 'monthly:2026-08', 'all-time'). Not a ledger — just an upserted counter,
 * incremented as financial StreamEvents (cheer, subscribe, superchat, gift,
 * donation, ...) arrive, normalized to one unit via tipCupConfig.conversionRates.
 */
export const tipCupTotals = pgTable('tip_cup_totals', {
  id: serial('id').primaryKey(),
  periodKey: varchar('period_key', { length: 64 }).notNull().unique(),
  totalUnits: real('total_units').default(0).notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

/** Singleton config row (id 1) for the tip-cup overlay's reset period, goal, and per-source conversion rates. */
export const tipCupConfig = pgTable('tip_cup_config', {
  id: serial('id').primaryKey(),
  resetPeriod: varchar('reset_period', { length: 16 }).default('session').notNull(), // 'session'|'daily'|'monthly'|'all-time'
  // IANA zone (e.g. 'America/Los_Angeles') the daily/monthly period boundary is computed in —
  // without this, "daily" resets at midnight UTC regardless of where the streamer actually is.
  timezone: varchar('timezone', { length: 64 }).default('UTC').notNull(),
  goalUnits: real('goal_units').default(100).notNull(),
  unitLabel: varchar('unit_label', { length: 16 }).default('$').notNull(),
  conversionRates: jsonb('conversion_rates').$type<Record<string, number>>().default({}).notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

// --- TTS / SFX (Phase 8) ---

export const ttsQueueHistory = pgTable('tts_queue_history', {
  id: bigserial('id', { mode: 'number' }).primaryKey(),
  itemType: varchar('item_type', { length: 16 }).notNull(), // 'tts' | 'sfx' | 'media'
  payload: jsonb('payload').$type<Record<string, unknown>>(),
  playedAt: timestamp('played_at', { withTimezone: true }).defaultNow().notNull(),
});

export const sfxLibrary = pgTable('sfx_library', {
  id: serial('id').primaryKey(),
  name: varchar('name', { length: 255 }).notNull(),
  filePath: text('file_path').notNull(),
  durationMs: integer('duration_ms'),
  uploadedAt: timestamp('uploaded_at', { withTimezone: true }).defaultNow().notNull(),
});

/** Per-user TTS voice assignment, keyed by platform+userId — read on every chat/redemption TTS speak. */
export const voiceProfiles = pgTable(
  'voice_profiles',
  {
    id: serial('id').primaryKey(),
    platform: varchar('platform', { length: 32 }).notNull(),
    userId: varchar('user_id', { length: 255 }).notNull(),
    username: varchar('username', { length: 255 }),
    engine: varchar('engine', { length: 32 }).notNull(), // 'piper'|'elevenlabs'|'azure'|'google'
    voiceId: varchar('voice_id', { length: 255 }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [uniqueIndex('voice_profiles_platform_user_idx').on(t.platform, t.userId)],
);

// --- AI personas (Phase 9) ---

export const personas = pgTable('personas', {
  id: serial('id').primaryKey(),
  name: varchar('name', { length: 255 }).notNull(),
  avatarUrl: text('avatar_url'),
  systemPrompt: text('system_prompt').notNull(),
  ollamaModel: varchar('ollama_model', { length: 255 }).notNull(),
  voiceProfileId: varchar('voice_profile_id', { length: 255 }),
  memoryScope: varchar('memory_scope', { length: 16 }).default('session').notNull(), // 'global'|'per-user'|'session'
  triggerConfig: jsonb('trigger_config').$type<Record<string, unknown>>(),
  cooldownMs: integer('cooldown_ms').default(0).notNull(),
  moodModifiers: jsonb('mood_modifiers').$type<Record<string, unknown>>(),
  enabled: boolean('enabled').default(true).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

/**
 * One row per (personaId, scopeKey) bucket, enforced by a unique index —
 * without it, two concurrent replies in the same scope both read-modify-write
 * and one exchange silently drops. packages/ai's appendMemory relies on this
 * index for an ON CONFLICT upsert plus a row lock, not just app-level care.
 */
export const personaMemory = pgTable(
  'persona_memory',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    personaId: integer('persona_id')
      .references(() => personas.id, { onDelete: 'cascade' })
      .notNull(),
    scopeKey: varchar('scope_key', { length: 255 }).notNull(), // user_id | 'global' | session_id
    messages: jsonb('messages')
      .$type<Array<{ role: string; content: string }>>()
      .default([])
      .notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [uniqueIndex('persona_memory_persona_scope_idx').on(t.personaId, t.scopeKey)],
);

// --- Integrations config (Phase 6) ---

/** config holds encrypted secrets (webhook secrets, API keys) — never store plaintext. */
export const integrations = pgTable('integrations', {
  id: serial('id').primaryKey(),
  name: varchar('name', { length: 64 }).notNull().unique(),
  enabled: boolean('enabled').default(false).notNull(),
  config: jsonb('config').$type<Record<string, unknown>>().default({}).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

// --- Platform accounts — BYO OAuth credentials (Phase 1/3/4 requirement) ---

/**
 * oauthClientId/oauthClientSecret are the STREAMER'S OWN Twitch Developer
 * app / Google Cloud OAuth client — never a value shared across installs.
 * All four secret columns are encrypted with packages/shared's crypto util
 * before being written here.
 */
export const platformAccounts = pgTable(
  'platform_accounts',
  {
    id: serial('id').primaryKey(),
    platform: varchar('platform', { length: 32 }).notNull(), // 'twitch' | 'youtube' | 'tiktok'
    role: varchar('role', { length: 16 }).notNull(), // 'streamer' | 'bot'
    oauthClientId: text('oauth_client_id'),
    oauthClientSecret: text('oauth_client_secret'),
    accessToken: text('access_token'),
    refreshToken: text('refresh_token'),
    externalUserId: varchar('external_user_id', { length: 255 }),
    username: varchar('username', { length: 255 }),
    /** Scopes Twitch actually granted this token; null until read. */
    grantedScopes: jsonb('granted_scopes').$type<string[]>(),
    connectedAt: timestamp('connected_at', { withTimezone: true }),
    // Lets a streamer stop a connected account from being acted on (chat/EventSub/commands)
    // without re-running OAuth to reconnect it later — connectors treat a disabled row exactly
    // like "no account connected" (see each platform's loadRow/loadYoutubeAccounts/
    // loadTikTokAccount), but the stored tokens/config are left untouched.
    enabled: boolean('enabled').default(true).notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [uniqueIndex('platform_accounts_platform_role_idx').on(t.platform, t.role)],
);

// --- Loyalty / watch-time / rewards store (Phase 2/10/14) ---

/** Platform-agnostic currency ledger — works for Twitch, YouTube, and TikTok viewers alike. */
export const loyaltyPoints = pgTable(
  'loyalty_points',
  {
    id: serial('id').primaryKey(),
    platform: varchar('platform', { length: 32 }).notNull(),
    userId: varchar('user_id', { length: 255 }).notNull(),
    username: varchar('username', { length: 255 }).notNull(),
    // Was `bigserial` — a sequence-backed auto-increment column, not a value column. That gave
    // every install a pointless sequence and a spurious DEFAULT nextval() on any insert that
    // omitted balance. `bigint` is a plain 64-bit value column, which is what a balance is.
    balance: bigint('balance', { mode: 'number' }).default(0).notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('loyalty_points_platform_user_idx').on(t.platform, t.userId),
    // getLeaderboard/the credits overlay both ORDER BY balance DESC LIMIT n with no supporting
    // index (C6 in the engineering review) — every call was a full scan + top-N sort. Live table
    // already holds 27k+ rows for a single streamer. A plain ascending btree index still serves
    // a DESC ORDER BY via a backward index scan, so no separate desc() index is needed.
    index('loyalty_points_balance_idx').on(t.balance),
  ],
);

export const redemptionStoreItems = pgTable(
  'redemption_store_items',
  {
    id: serial('id').primaryKey(),
    name: varchar('name', { length: 255 }).notNull(),
    cost: integer('cost').notNull(),
    description: text('description'),
    enabled: boolean('enabled').default(true).notNull(),
    fulfillmentType: varchar('fulfillment_type', { length: 16 }).default('manual').notNull(), // 'manual'|'action_trigger'
    linkedActionId: integer('linked_action_id').references(() => actions.id, {
      onDelete: 'set null',
    }),
  },
  (t) => [index('redemption_store_items_linked_action_idx').on(t.linkedActionId)],
);

export const redemptionLog = pgTable(
  'redemption_log',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    itemId: integer('item_id')
      .references(() => redemptionStoreItems.id, { onDelete: 'cascade' })
      .notNull(),
    platform: varchar('platform', { length: 32 }).notNull(),
    userId: varchar('user_id', { length: 255 }).notNull(),
    username: varchar('username', { length: 255 }).notNull(),
    redeemedAt: timestamp('redeemed_at', { withTimezone: true }).defaultNow().notNull(),
    status: varchar('status', { length: 16 }).default('pending').notNull(), // 'pending'|'fulfilled'|'rejected'
    /** What was paid, to give back on a rejection; null on rows from before this was kept. */
    cost: integer('cost'),
  },
  (t) => [index('redemption_log_item_idx').on(t.itemId)],
);

/**
 * Per-transaction record of every loyalty balance change (earn, spend,
 * redemption) — powers the viewer-facing history endpoint (Phase 14).
 * `loyaltyPoints.balance` stays the fast running total; this is the audit
 * trail behind it.
 */
export const loyaltyLedger = pgTable(
  'loyalty_ledger',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    platform: varchar('platform', { length: 32 }).notNull(),
    userId: varchar('user_id', { length: 255 }).notNull(),
    delta: integer('delta').notNull(),
    reason: varchar('reason', { length: 64 }).notNull(), // 'points.add'|'points.subtract'|'redeem'|'songrequest'
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index('loyalty_ledger_platform_user_idx').on(t.platform, t.userId, t.createdAt),
    // Viewer of the month reads one month across all viewers.
    index('loyalty_ledger_created_idx').on(t.createdAt),
  ],
);

/** Viewer-submitted song requests (Phase 14 public-api front door + chat-command path). */
export const songRequests = pgTable(
  'song_requests',
  {
    id: serial('id').primaryKey(),
    platform: varchar('platform', { length: 32 }).notNull(),
    userId: varchar('user_id', { length: 255 }).notNull(),
    username: varchar('username', { length: 255 }).notNull(),
    query: text('query').notNull(),
    /** Points paid for it, given back when it cannot be played. */
    cost: integer('cost').default(0).notNull(),
    status: varchar('status', { length: 16 }).default('queued').notNull(), // 'queued'|'playing'|'played'|'rejected'
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    // Backs the queue-drain query pattern `WHERE status = 'queued' ORDER BY created_at` — a
    // partial index so it only covers the (small, actively-scanned) queued slice, not the
    // full history of played/rejected rows.
    index('song_requests_queued_created_idx').on(t.createdAt).where(sql`${t.status} = 'queued'`),
  ],
);

/** Backing table for watch-time accrual — maintained from viewer.join/viewer.leave events. */
export const activeViewers = pgTable(
  'active_viewers',
  {
    id: serial('id').primaryKey(),
    platform: varchar('platform', { length: 32 }).notNull(),
    userId: varchar('user_id', { length: 255 }).notNull(),
    username: varchar('username', { length: 255 }).notNull(),
    joinedAt: timestamp('joined_at', { withTimezone: true }).defaultNow().notNull(),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [uniqueIndex('active_viewers_platform_user_idx').on(t.platform, t.userId)],
);

/**
 * One summary row per platform per watch-time accrual tick (M6 in the engineering review):
 * accrueWatchTimePoints's bulk INSERT...ON CONFLICT updates loyalty_points balances directly but
 * — unlike every other loyalty path (adjustLoyaltyBalance, redeemStoreItem, transferLoyaltyPoints)
 * — writes no loyaltyLedger row, since a per-VIEWER ledger entry every tick would be ~39M rows/day
 * at 27k concurrent viewers (live-measured: 159,056 points issued, 0 ledger rows). A per-platform
 * SUMMARY row here is a deliberate middle ground: enough to reconstruct "how many points did
 * watch-time accrual award, to how many viewers, at what rate, and when" for an audit/dispute,
 * without the per-viewer write volume. It does NOT let you answer "how many watch-time points did
 * viewer X specifically earn" after the fact — that gap is accepted and documented here, not
 * silently missing.
 */
export const watchTimeAccruals = pgTable(
  'watch_time_accruals',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    platform: varchar('platform', { length: 32 }).notNull(),
    viewerCount: integer('viewer_count').notNull(),
    ratePerViewer: integer('rate_per_viewer').notNull(),
    totalAwarded: integer('total_awarded').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index('watch_time_accruals_platform_created_idx').on(t.platform, t.createdAt)],
);

// --- Twitch channel point rewards (Phase 3) ---

/**
 * Mirrors Twitch's Custom Reward object. rewardId is Twitch's own id — source
 * of truth is Twitch's API; this table is a local cache the Dashboard reads
 * without round-tripping Helix on every page load.
 */
export const twitchChannelPointRewards = pgTable(
  'twitch_channel_point_rewards',
  {
    id: serial('id').primaryKey(),
    rewardId: varchar('reward_id', { length: 255 }).notNull().unique(),
    title: varchar('title', { length: 255 }).notNull(),
    cost: integer('cost').notNull(),
    prompt: text('prompt'),
    enabled: boolean('enabled').default(true).notNull(),
    backgroundColor: varchar('background_color', { length: 16 }),
    isUserInputRequired: boolean('is_user_input_required').default(false).notNull(),
    linkedActionId: integer('linked_action_id').references(() => actions.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index('twitch_rewards_linked_action_idx').on(t.linkedActionId)],
);

// --- YouTube connector (Phase 4) ---

/**
 * YouTube has no native "timeout" — mod.timeout is implemented as a temporary
 * liveChatBan plus our own scheduled removal, so the service must persist
 * pending removals to survive a restart (an in-memory-only timer would leave
 * a viewer banned forever if the process restarted mid-timeout).
 */
export const youtubeTimedBans = pgTable('youtube_timed_bans', {
  id: serial('id').primaryKey(),
  liveChatId: varchar('live_chat_id', { length: 255 }).notNull(),
  banId: varchar('ban_id', { length: 255 }).notNull(), // YouTube's liveChatBan resource id
  bannedUserId: varchar('banned_user_id', { length: 255 }).notNull(),
  bannedUsername: varchar('banned_username', { length: 255 }),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  liftedAt: timestamp('lifted_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

// --- Plugin registry (Phase 13) ---

export const plugins = pgTable('plugins', {
  id: serial('id').primaryKey(),
  name: varchar('name', { length: 255 }).notNull().unique(),
  type: varchar('type', { length: 16 }).notNull(), // 'platform'|'integration'|'action-step'|'feature'
  enabled: boolean('enabled').default(true).notNull(),
  config: jsonb('config').$type<Record<string, unknown>>().default({}).notNull(),
});

// --- Generic connections (Phase 6) ---
//
// The fixed integrations (StreamElements, OBS, VTube Studio, ...) are one row
// each in `integrations` above, keyed by name. The two generic integrations
// (websocket-client, http-poll) instead let the streamer define any number of
// named instances, so each gets its own table keyed by instance name.

/**
 * authHeaderValue is encrypted with packages/shared's crypto util before
 * being written here, same as every other secret column.
 */
export const websocketClientInstances = pgTable('websocket_client_instances', {
  id: serial('id').primaryKey(),
  name: varchar('name', { length: 255 }).notNull().unique(),
  enabled: boolean('enabled').default(true).notNull(),
  url: text('url').notNull(),
  authHeaderName: varchar('auth_header_name', { length: 255 }),
  authHeaderValue: text('auth_header_value'),
  /** { initialDelayMs, maxDelayMs } for reconnect backoff. */
  reconnectPolicy: jsonb('reconnect_policy').$type<Record<string, unknown>>().default({}).notNull(),
  /** JSONPath-based rules mapping an incoming JSON message to a StreamEvent, e.g. [{ eventType, sourcePath, dataPath }]. */
  mapping: jsonb('mapping').$type<Array<Record<string, unknown>>>().default([]).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

/**
 * Multiple named DonorDrive fundraisers — same "generic named instances" shape as
 * websocketClientInstances/httpPollInstances above, so a streamer running e.g. a personal Extra
 * Life page alongside a team St Jude PLAY Live page (or just wanting two independently
 * toggle-able drives) doesn't need to pick one. Per-instance donation dedupe state
 * (lastDonationId) stays in Redis, keyed by this row's id — matches the existing donordrive.ts
 * convention rather than adding a column here that would need a write on every single donation.
 */
export const donorDriveInstances = pgTable('donor_drive_instances', {
  id: serial('id').primaryKey(),
  name: varchar('name', { length: 255 }).notNull().unique(),
  enabled: boolean('enabled').default(true).notNull(),
  /** The org's DonorDrive host, e.g. "www.extra-life.org" — API is hosted per-organization. */
  domain: varchar('domain', { length: 255 }).notNull(),
  /** Numeric participantID or urlAlias, found in the participant's Fundraising Page URL. */
  participantId: varchar('participant_id', { length: 255 }).notNull(),
  pollIntervalMs: integer('poll_interval_ms').default(30000).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

/** lastValue caches the last extracted value per instance, needed to diff on the next poll. */
export const httpPollInstances = pgTable('http_poll_instances', {
  id: serial('id').primaryKey(),
  name: varchar('name', { length: 255 }).notNull().unique(),
  enabled: boolean('enabled').default(true).notNull(),
  url: text('url').notNull(),
  method: varchar('method', { length: 8 }).default('GET').notNull(),
  headers: jsonb('headers').$type<Record<string, string>>().default({}).notNull(),
  pollIntervalMs: integer('poll_interval_ms').default(30000).notNull(),
  jsonPath: varchar('json_path', { length: 512 }).notNull(),
  diffStrategy: varchar('diff_strategy', { length: 32 }).default('any-change').notNull(), // 'any-change'|'numeric-increase'|'new-array-item'
  lastValue: jsonb('last_value'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

// --- Quotes (Tier 2 backlog: !quote add/!quote/!quote del, Nightbot/StreamElements-style) ---

/** No separate management UI — id doubles as the streamer-facing quote number ("!quote 12"),
 * managed entirely via chat commands (quote.command action step), matching how most streaming
 * bots handle this feature. Deleting a quote leaves a gap in the numbering, which is expected. */
export const quotes = pgTable('quotes', {
  id: serial('id').primaryKey(),
  text: text('text').notNull(),
  addedBy: varchar('added_by', { length: 255 }),
  addedAt: timestamp('added_at', { withTimezone: true }).defaultNow().notNull(),
});

// --- Raffles and polls (Tier 3 D1) ---

/**
 * Contests are intentionally not implemented yet (D2 remains undefined). Raffles and polls are
 * separate systems from each other, with their own tables, overlays, and action steps. Both use
 * platform+userId identity for deduplication; one entry/vote per viewer per raffle/poll.
 */

export const raffles = pgTable(
  'raffles',
  {
    id: serial('id').primaryKey(),
    name: varchar('name', { length: 255 }).notNull(),
    /** 'open' | 'closed' | 'cancelled' */
    status: varchar('status', { length: 16 }).notNull(),
    /** How many distinct winners to draw when the raffle closes. */
    winnerCount: integer('winner_count').default(1).notNull(),
    /** Multiplier applied to a subscriber/member-tier viewer's entry weight. 1 = no benefit. */
    subMultiplier: real('sub_multiplier').default(1).notNull(),
    /** Optional loyalty-point cost to enter; null = free. */
    entryCost: integer('entry_cost'),
    /** Optional auto-close duration from start; null = manual close only. */
    durationSeconds: integer('duration_seconds'),
    /** Computed from durationSeconds at create time; null when no auto-close. */
    endsAt: timestamp('ends_at', { withTimezone: true }),
    startedAt: timestamp('started_at', { withTimezone: true }).defaultNow().notNull(),
    endedAt: timestamp('ended_at', { withTimezone: true }),
    /** Template used for the chat + overlay winner announcement. */
    winnerMessage: text('winner_message'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    // M5 in the engineering review: createRaffle's check-then-insert (getOpenRaffle, then insert
    // if nothing found) had no index backing it, so two concurrent createRaffle calls could both
    // pass the check before either committed — live-reproduced 10/10 concurrent bursts creating
    // 2+ simultaneously-open raffles. A partial unique index on status='open' makes the second
    // concurrent INSERT fail with a real unique-violation instead of silently succeeding; the
    // repo function catches that violation and returns null, same contract as before.
    uniqueIndex('raffles_one_open_idx').on(t.status).where(sql`${t.status} = 'open'`),
  ],
);

export const raffleEntries = pgTable(
  'raffle_entries',
  {
    id: serial('id').primaryKey(),
    raffleId: integer('raffle_id')
      .references(() => raffles.id, { onDelete: 'cascade' })
      .notNull(),
    platform: varchar('platform', { length: 32 }).notNull(),
    userId: varchar('user_id', { length: 255 }).notNull(),
    username: varchar('username', { length: 255 }).notNull(),
    displayName: varchar('display_name', { length: 255 }),
    /** Effective weight for this entry after sub/multiplier is applied. */
    weight: real('weight').default(1).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [uniqueIndex('raffle_entries_raffle_user_idx').on(t.raffleId, t.platform, t.userId)],
);

export const polls = pgTable(
  'polls',
  {
    id: serial('id').primaryKey(),
    question: text('question').notNull(),
    /** 'open' | 'closed' | 'cancelled' */
    status: varchar('status', { length: 16 }).notNull(),
    /** Ordered list of answer choices. */
    options: jsonb('options').$type<string[]>().notNull(),
    /** Whether viewers may select more than one option; false for the MVP. */
    allowMultiple: boolean('allow_multiple').default(false).notNull(),
    /** Multiplier applied to a subscriber/member-tier viewer's vote weight. */
    subMultiplier: real('sub_multiplier').default(1).notNull(),
    durationSeconds: integer('duration_seconds'),
    endsAt: timestamp('ends_at', { withTimezone: true }),
    startedAt: timestamp('started_at', { withTimezone: true }).defaultNow().notNull(),
    endedAt: timestamp('ended_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    // Same M5 fix as raffles_one_open_idx above, for createPoll's identical check-then-insert.
    uniqueIndex('polls_one_open_idx').on(t.status).where(sql`${t.status} = 'open'`),
  ],
);

export const pollVotes = pgTable(
  'poll_votes',
  {
    id: serial('id').primaryKey(),
    pollId: integer('poll_id')
      .references(() => polls.id, { onDelete: 'cascade' })
      .notNull(),
    platform: varchar('platform', { length: 32 }).notNull(),
    userId: varchar('user_id', { length: 255 }).notNull(),
    username: varchar('username', { length: 255 }).notNull(),
    displayName: varchar('display_name', { length: 255 }),
    /** Index into polls.options. */
    optionIndex: integer('option_index').notNull(),
    weight: real('weight').default(1).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [uniqueIndex('poll_votes_poll_user_idx').on(t.pollId, t.platform, t.userId)],
);

// --- Chat games: bingo (#31) ---

/** Streamer-authored pool of possible board squares — same authoring shape as quotes above. A
 * board (see bingoBoard below) draws 24 of these at random (plus the fixed free center) each new
 * game; deleting/editing a phrase here never retroactively changes a board already in play, since
 * the board snapshots the drawn text at draw time rather than referencing this table live. */
export const bingoPhrases = pgTable('bingo_phrases', {
  id: serial('id').primaryKey(),
  text: varchar('text', { length: 255 }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

/** Singleton — one active board per install, same convention as tip_cup_totals. A fresh
 * `!bingo new` overwrites this row's `squares` rather than inserting a new one. Index 12 (the
 * center of a 5x5 grid) is always `null` — the free square, unmarkable and always "hit" for
 * line-completion purposes. */
export const bingoBoard = pgTable('bingo_board', {
  id: serial('id').primaryKey(),
  squares: jsonb('squares').$type<Array<{ text: string; marked: boolean } | null>>().notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

// --- Clips overlay (Tier 3 D5) ---

/**
 * Locally-uploaded clip files for the BRB/clips-filler overlay, alongside (not instead of) live
 * Twitch clips fetched on demand from Helix (see packages/twitch/src/api.ts's getTopClips) —
 * Twitch clips are never persisted here, only local uploads are, since Twitch's own API is
 * already the source of truth for those and re-storing them would just be a stale cache.
 *
 * `orientation` is streamer-tagged at upload time, not probed from the file — this repo has no
 * video-dimension-probing dependency (music-metadata, the one A/V lib already here, is audio-only)
 * and pulling in ffmpeg/ffprobe just for this one field would be a heavy new native dependency for
 * a fact the uploader already knows when they pick the file (a vertical phone-recorded highlight
 * vs. a landscape OBS clip). The clips overlay's client-side script renders either orientation
 * correctly regardless (object-fit: contain, centered) — this field is purely a *filter*, letting
 * a streamer running separate horizontal/vertical OBS scenes pull only the matching pool via the
 * overlay's `?orientation=` query param, not a rendering-correctness requirement.
 */
export const clipUploads = pgTable('clip_uploads', {
  id: serial('id').primaryKey(),
  name: varchar('name', { length: 255 }).notNull(),
  filePath: text('file_path').notNull(), // filename under CLIPS_DIR — see packages/overlays/src/clips.ts
  orientation: varchar('orientation', { length: 16 }).default('horizontal').notNull(), // 'horizontal' | 'vertical'
  durationMs: integer('duration_ms'),
  uploadedAt: timestamp('uploaded_at', { withTimezone: true }).defaultNow().notNull(),
});

// --- End-credits overlay (Tier 3 D6) ---

/** Singleton config (id 1) for the end-credits overlay's tunable section sizes and scroll speed —
 * same "id=1 singleton row" convention as tip_cup_config/bingo_board. Everything the credits
 * overlay actually renders (all-time points leaderboard, per-session top chatters, per-session
 * recent subs/gifts/cheers/donations) is computed live from loyalty_points/chat_messages/events
 * at snapshot time (see packages/overlays/src/credits.ts) — this table only holds the "how many of
 * each" / "how fast" knobs, not the credited data itself. */
export const creditsConfig = pgTable('credits_config', {
  id: serial('id').primaryKey(),
  topPointsCount: integer('top_points_count').default(10).notNull(),
  topChattersCount: integer('top_chatters_count').default(10).notNull(),
  recentSupportersCount: integer('recent_supporters_count').default(15).notNull(),
  scrollSpeedPxPerSec: integer('scroll_speed_px_per_sec').default(40).notNull(),
});

// --- Pokeball overlay ---

/** The pokeball overlay's party: the row id is the ball (1 to 6). No row or a null pokemon_id
 * means that ball is closed. */
export const pokeballState = pgTable('pokeball_state', {
  id: serial('id').primaryKey(),
  pokemonId: integer('pokemon_id'),
  name: varchar('name', { length: 64 }),
  ball: varchar('ball', { length: 16 }).default('stream').notNull(), // an id of shared's POKEBALLS
});

/** Parties saved under a name, such as the game they are for. */
export const pokeballSets = pgTable('pokeball_sets', {
  id: serial('id').primaryKey(),
  name: varchar('name', { length: 64 }).notNull().unique(),
  /** The six places in order, balls included. */
  party: jsonb('party')
    .$type<{ ball: string; pokemon: { id: number; name: string } | null }[]>()
    .notNull(),
});

// --- Auto-moderation rule engine (Tier 3 D3) ---

/**
 * The general rule engine on top of `chat.link_guard` (bare-URL detection only, seeded via
 * migration 0016 as part of `!permit` — kept separate, not folded into this table, since it fires
 * unconditionally on every chat.message rather than being one row here a streamer can disable).
 * Every enabled row is evaluated against every chat.message by `automod.check` (see
 * packages/core/src/plugins/builtin/automod.ts) — one table for every rule *type* rather than a
 * table-per-type (word list, symbol-spam, color-spam) since all three share the exact same
 * shape (a pattern/threshold, an action, an exemption level, enabled/disabled) and a streamer
 * managing them (dashboard page + `!automod` chat commands, per the 2026-08-06 design Q&A) wants
 * one unified list, not three separate CRUD surfaces.
 */
export const automodRules = pgTable('automod_rules', {
  id: serial('id').primaryKey(),
  name: varchar('name', { length: 255 }).notNull(),
  // 'word' | 'symbol_spam' | 'color_spam' | 'caps_spam' | 'longmessage' | 'repeated_chars' |
  // 'emote_spam' — see packages/core/src/plugins/builtin/automod.ts's findTrippedRule for what
  // each type actually checks.
  ruleType: varchar('rule_type', { length: 32 }).notNull(),
  // 'word': a literal word/phrase to match (case-insensitive substring). Every other rule type
  // is unused here — they all read `threshold`/`minLength` instead; pattern is null for them.
  pattern: text('pattern'),
  // 'symbol_spam'/'caps_spam': max fraction (0-1) of non-alphanumeric/uppercase characters
  // allowed before a message trips the rule. 'color_spam': max fraction of the message that may
  // be a Twitch color-code control sequence / cheermote-style repeated character run.
  // 'longmessage': plain max character-count (not a fraction). 'repeated_chars': max consecutive
  // repeats of any single character. 'emote_spam': max count of emote references. Unused
  // ('null') for 'word' rules.
  threshold: real('threshold'),
  // Only meaningful for 'symbol_spam', 'caps_spam', and 'repeated_chars' — the rule is skipped
  // entirely for messages shorter than this, so e.g. a 3-character "!!!" doesn't trip
  // symbol_spam just because it's 100% punctuation. Null for rule types that don't use it.
  minLength: integer('min_length'),
  action: varchar('action', { length: 16 }).default('warn').notNull(), // 'warn' | 'delete' | 'timeout'
  // Only meaningful when action = 'timeout' — mirrors game.votekick's own timeoutSeconds config
  // field naming (repo/settings.ts's getVotekickSettings) for consistency across this codebase's
  // two mod.timeout-dispatching features.
  timeoutSeconds: integer('timeout_seconds').default(600).notNull(),
  // Below this UserLevel, a rule doesn't apply — 'everyone' means it applies to all non-mod/
  // broadcaster chatters (same floor chat.link_guard already uses), 'subscriber' means subs/VIPs/
  // mods/broadcaster are all exempt, etc. Stored as UserLevel's string values directly (varchar,
  // matching this codebase's existing enum-as-varchar convention — see users.role's own comment).
  exemptAtLevel: varchar('exempt_at_level', { length: 16 }).default('moderator').notNull(),
  enabled: boolean('enabled').default(true).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

// --- Game queue: "who's up next to play" viewer queue (Tier 3 D4) ---

/**
 * Singleton config row (id 1), same "id=1 singleton" convention as tip_cup_config/credits_config/
 * bingo_board. maxSize defaults to 20 (a sane cap, not uncapped — per D4's spec a streamer always
 * has *some* limit, even if they bump it way up) rather than null-meaning-uncapped, so a fresh
 * install can't accidentally accept an unbounded queue before a streamer has visited the
 * dashboard to configure it.
 */
export const gameQueueConfig = pgTable('game_queue_config', {
  id: serial('id').primaryKey(),
  maxSize: integer('max_size').default(20).notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

/**
 * One row per queued viewer. No separate position column — position is derived from joinedAt
 * order (repo/queue.ts's listQueue/getQueuePosition), same "derive order from a timestamp column"
 * convention this schema already uses (raffle_entries, poll_votes) rather than maintaining a
 * redundant integer that would need renumbering every time someone is removed/popped from the
 * middle of the queue. Persistent by design (Tier 3 D4 spec) — nothing clears this table on a new
 * stream session; only game.queue_manage's explicit `!queue clear` (or the dashboard's Clear
 * button) empties it.
 */
export const gameQueueEntries = pgTable(
  'game_queue_entries',
  {
    id: serial('id').primaryKey(),
    platform: varchar('platform', { length: 32 }).notNull(),
    userId: varchar('user_id', { length: 255 }).notNull(),
    username: varchar('username', { length: 255 }).notNull(),
    displayName: varchar('display_name', { length: 255 }),
    joinedAt: timestamp('joined_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [uniqueIndex('game_queue_entries_platform_user_idx').on(t.platform, t.userId)],
);

// --- Shared overlay settings and uploaded assets (STREAM-23) ---

export const overlaySettings = pgTable('overlay_settings', {
  overlay: varchar('overlay', { length: 255 }).primaryKey(),
  settings: jsonb('settings').$type<Record<string, unknown>>().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

export const overlayAssets = pgTable('overlay_assets', {
  id: serial('id').primaryKey(),
  name: varchar('name', { length: 255 }).notNull(),
  fileName: varchar('file_name', { length: 255 }).notNull().unique(),
  kind: varchar('kind', { length: 16 }).notNull(), // 'image' | 'sound' | 'video'
  size: integer('size').notNull(),
  uploadedAt: timestamp('uploaded_at', { withTimezone: true }).defaultNow().notNull(),
});

// --- Action engine: run history, per-action queues, timer gates (STREAM-35, STREAM-27) ---

/** One row per action run. Doubles as the persisted queue: a run waiting its turn is a row with
 * status 'queued', so queues survive a restart. */
export const actionRuns = pgTable(
  'action_runs',
  {
    id: serial('id').primaryKey(),
    actionId: integer('action_id').references(() => actions.id, { onDelete: 'set null' }),
    actionName: varchar('action_name', { length: 255 }).notNull(),
    // 'queued' | 'running' | 'ok' | 'failed' | 'skipped' | 'interrupted'
    status: varchar('status', { length: 16 }).notNull(),
    queue: varchar('queue', { length: 64 }),
    // 'event' | 'timer' | 'manual' | 'websocket' | 'redeem' | 'action' | 'rerun'
    origin: varchar('origin', { length: 16 }).notNull(),
    event: jsonb('event').$type<Record<string, unknown>>().notNull(),
    /** The real event of a run waiting in a queue; null as soon as it ends or is skipped. */
    liveEvent: jsonb('live_event').$type<Record<string, unknown>>(),
    /** Ancestor action ids + depth, carried across a queue so loop protection still applies. */
    chain: jsonb('chain').$type<number[]>().default([]).notNull(),
    depth: integer('depth').default(0).notNull(),
    steps: jsonb('steps').$type<Record<string, unknown>[]>().default([]).notNull(),
    /** Failures reported back later by the service that ran a dispatched step. */
    reports: jsonb('reports').$type<{ part: string; error: string }[]>().default([]).notNull(),
    note: text('note'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
  },
  (t) => [
    index('action_runs_created_idx').on(t.createdAt),
    index('action_runs_queue_status_idx').on(t.queue, t.status, t.id),
  ],
);

/** An action with a row here runs through the named queue, one run at a time. */
export const actionQueues = pgTable('action_queues', {
  actionId: integer('action_id')
    .primaryKey()
    .references(() => actions.id, { onDelete: 'cascade' }),
  queue: varchar('queue', { length: 64 }).notNull(),
});

/** Singleton (id 1). keepDays 0 = keep no history. */
export const actionHistorySettings = pgTable('action_history_settings', {
  id: serial('id').primaryKey(),
  keepDays: integer('keep_days').default(7).notNull(),
});

/** Extra gates and state for an action on a timer, or one with a rotating message step. */
export const timerRules = pgTable('timer_rules', {
  actionId: integer('action_id')
    .primaryKey()
    .references(() => actions.id, { onDelete: 'cascade' }),
  onlyWhenLive: boolean('only_when_live').default(false).notNull(),
  minChatLines: integer('min_chat_lines').default(0).notNull(),
  /** Chat lines seen since the timer last ran. */
  chatLines: integer('chat_lines').default(0).notNull(),
  /** Posts made so far by each chat.rotate step, keyed by the step's place in the action. */
  rotations: jsonb('rotations').$type<Record<string, number>>().default({}).notNull(),
});

// --- Screen games: catching, drop/plinko, stream avatars (STREAM-42/43/44) ---

/** One row per game ('catch' | 'drop' | 'avatars'); read through @streamtool/shared's
 * normalize*Settings, so a missing row means "off with defaults". */
export const screenGameSettings = pgTable('screen_game_settings', {
  game: varchar('game', { length: 16 }).primaryKey(),
  settings: jsonb('settings').$type<Record<string, unknown>>().notNull(),
});

/** What has been fetched from PokeAPI and its sprite repository, so a restart or an outage there
 * does not empty the game. `value` is JSON for the species list and base64 for sprites. */
export const pokeapiCache = pgTable('pokeapi_cache', {
  key: varchar('key', { length: 64 }).primaryKey(),
  value: text('value').notNull(),
});

/** Every wild Pokemon that has appeared. At most one is 'open' at a time (partial unique index). */
export const catchSpawns = pgTable(
  'catch_spawns',
  {
    id: serial('id').primaryKey(),
    pokemonId: integer('pokemon_id').notNull(),
    name: varchar('name', { length: 64 }).notNull(),
    status: varchar('status', { length: 8 }).notNull().default('open'), // 'open' | 'caught' | 'fled'
    /** Balls thrown so far, per `platform:userId`. */
    throws: jsonb('throws').$type<Record<string, number>>().notNull().default({}),
    caughtBy: varchar('caught_by', { length: 255 }),
    spawnedAt: timestamp('spawned_at', { withTimezone: true }).defaultNow().notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  },
  (t) => [
    uniqueIndex('catch_spawns_one_open_idx').on(t.status).where(sql`${t.status} = 'open'`),
    index('catch_spawns_spawned_idx').on(t.spawnedAt), // the loop's last-spawn lookup
  ],
);

export const pokedexEntries = pgTable(
  'pokedex_entries',
  {
    id: serial('id').primaryKey(),
    platform: varchar('platform', { length: 32 }).notNull(),
    userId: varchar('user_id', { length: 255 }).notNull(),
    username: varchar('username', { length: 255 }).notNull(),
    /** What is shown. A YouTube username is a channel id. */
    displayName: varchar('display_name', { length: 255 }).notNull().default(''),
    pokemonId: integer('pokemon_id').notNull(),
    name: varchar('name', { length: 64 }).notNull(),
    count: integer('count').notNull().default(1),
    firstCaughtAt: timestamp('first_caught_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [uniqueIndex('pokedex_entries_viewer_species_idx').on(t.platform, t.userId, t.pokemonId)],
);

export const dropThrows = pgTable(
  'drop_throws',
  {
    id: serial('id').primaryKey(),
    kind: varchar('kind', { length: 12 }).notNull(), // 'parachute' | 'plinko'
    platform: varchar('platform', { length: 32 }).notNull(),
    userId: varchar('user_id', { length: 255 }).notNull(),
    username: varchar('username', { length: 255 }).notNull(),
    displayName: varchar('display_name', { length: 255 }).notNull().default(''),
    seed: bigint('seed', { mode: 'number' }).notNull(),
    score: integer('score').notNull(),
    /** Calendar day in the configured zone, for "today's best". */
    day: varchar('day', { length: 10 }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index('drop_throws_day_idx').on(t.day, t.kind, t.score),
    index('drop_throws_viewer_idx').on(t.platform, t.userId, t.createdAt), // cooldown lookup
  ],
);

export const avatarProfiles = pgTable(
  'avatar_profiles',
  {
    id: serial('id').primaryKey(),
    platform: varchar('platform', { length: 32 }).notNull(),
    userId: varchar('user_id', { length: 255 }).notNull(),
    username: varchar('username', { length: 255 }).notNull(),
    displayName: varchar('display_name', { length: 255 }).notNull(),
    outfit: varchar('outfit', { length: 32 }).notNull().default('default'),
    ownedOutfits: jsonb('owned_outfits').$type<string[]>().notNull().default([]),
    hugsOptOut: boolean('hugs_opt_out').notNull().default(false),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('avatar_profiles_viewer_idx').on(t.platform, t.userId),
    index('avatar_profiles_seen_idx').on(t.lastSeenAt),
  ],
);

/** Viewers kept off the screen: hidden on the dashboard ('manual'), or by a platform ban/timeout
 * ('platform', lifted by an unban). One row per viewer: `viewer` is the userId, or a lower-cased
 * username for someone not seen yet; `until` null means until removed. */
export const screenBlocks = pgTable(
  'screen_blocks',
  {
    id: serial('id').primaryKey(),
    platform: varchar('platform', { length: 32 }).notNull(),
    viewer: varchar('viewer', { length: 255 }).notNull(),
    name: varchar('name', { length: 255 }).notNull().default(''),
    source: varchar('source', { length: 8 }).notNull().default('manual'),
    until: timestamp('until', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [uniqueIndex('screen_blocks_viewer_idx').on(t.platform, t.viewer)],
);

// --- Points games (STREAM-41, STREAM-51, STREAM-52) ---

/** One row per game that has been configured. No row means the game is off, with defaults. */
export const gameSettings = pgTable('game_settings', {
  game: varchar('game', { length: 32 }).primaryKey(),
  enabled: boolean('enabled').default(false).notNull(),
  config: jsonb('config').$type<Record<string, unknown>>().default({}).notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

export const prizeWheels = pgTable('prize_wheels', {
  id: serial('id').primaryKey(),
  name: varchar('name', { length: 100 }).notNull().unique(),
  /** 'entries' (the list below) | 'raffle' (everyone who entered the open raffle) */
  source: varchar('source', { length: 16 }).default('entries').notNull(),
  entries: jsonb('entries')
    .$type<Array<{ label: string; weight: number; color: string; actionId: number | null }>>()
    .default([])
    .notNull(),
  actionId: integer('action_id').references(() => actions.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

/**
 * A wheel spin, boss fight, heist or guessing round. `state` is everything the overlay may see;
 * `secret` (answers, outcomes still to come, who to reply to) never leaves the server.
 */
export const gameRounds = pgTable(
  'game_rounds',
  {
    id: serial('id').primaryKey(),
    game: varchar('game', { length: 32 }).notNull(),
    /** 'wheel' | 'boss' | 'heist' | 'guess' — one open round per lane */
    lane: varchar('lane', { length: 16 }).notNull(),
    /** 'queued' | 'open' | 'done' | 'cancelled' */
    status: varchar('status', { length: 16 }).notNull(),
    state: jsonb('state').$type<Record<string, unknown>>().notNull(),
    secret: jsonb('secret').$type<Record<string, unknown>>().notNull(),
    /** When the game loop next acts on an open round. */
    endsAt: timestamp('ends_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    endedAt: timestamp('ended_at', { withTimezone: true }),
  },
  (t) => [
    uniqueIndex('game_rounds_one_open_idx').on(t.lane).where(sql`status = 'open'`),
    index('game_rounds_game_created_idx').on(t.game, t.createdAt),
  ],
);

export const gamePlayers = pgTable(
  'game_players',
  {
    id: serial('id').primaryKey(),
    roundId: integer('round_id')
      .notNull()
      .references(() => gameRounds.id, { onDelete: 'cascade' }),
    platform: varchar('platform', { length: 32 }).notNull(),
    userId: varchar('user_id', { length: 255 }).notNull(),
    username: varchar('username', { length: 255 }).notNull(),
    /** Display name already checked against auto-moderation; safe to show. */
    screenName: varchar('screen_name', { length: 64 }).notNull(),
    /** Points taken from this viewer for this round, for payouts and refunds. */
    stake: integer('stake').default(0).notNull(),
    /** Boss damage. */
    score: integer('score').default(0).notNull(),
  },
  (t) => [uniqueIndex('game_players_round_user_idx').on(t.roundId, t.platform, t.userId)],
);

/** Events that have already played a game, so a redelivered one does not play twice. Pruned
 * after a day. */
export const gameEvents = pgTable('game_events', {
  key: varchar('key', { length: 320 }).primaryKey(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

/** One row per counted play, for the per-viewer cooldown and hourly limit. Pruned after a day. */
export const gamePlays = pgTable(
  'game_plays',
  {
    id: serial('id').primaryKey(),
    game: varchar('game', { length: 32 }).notNull(),
    platform: varchar('platform', { length: 32 }).notNull(),
    userId: varchar('user_id', { length: 255 }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index('game_plays_viewer_idx').on(t.game, t.platform, t.userId, t.createdAt)],
);

// --- Twitch tools: ad breaks, raid out, panic button, temporary VIP ---

/** One JSON settings (or small state) blob per feature, e.g. 'ads', 'ads-state', 'raid', 'viewers'. */
export const featureSettings = pgTable('feature_settings', {
  feature: varchar('feature', { length: 64 }).primaryKey(),
  settings: jsonb('settings').$type<Record<string, unknown>>().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

export const adBreaks = pgTable('ad_breaks', {
  id: serial('id').primaryKey(),
  startedAt: timestamp('started_at', { withTimezone: true }).notNull(),
  endsAt: timestamp('ends_at', { withTimezone: true }).notNull(),
  durationSeconds: integer('duration_seconds').notNull(),
  automatic: boolean('automatic').default(false).notNull(),
  endedAt: timestamp('ended_at', { withTimezone: true }),
});

export const raids = pgTable(
  'raids',
  {
    id: serial('id').primaryKey(),
    status: varchar('status', { length: 16 }).notNull(), // voting|starting|started|cancelled|failed
    candidates: jsonb('candidates').$type<Record<string, unknown>[]>().notNull(),
    targetLogin: varchar('target_login', { length: 64 }),
    endsAt: timestamp('ends_at', { withTimezone: true }),
    error: text('error'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [uniqueIndex('raids_one_voting_idx').on(t.status).where(sql`status = 'voting'`)],
);

export const raidVotes = pgTable(
  'raid_votes',
  {
    id: serial('id').primaryKey(),
    raidId: integer('raid_id')
      .notNull()
      .references(() => raids.id, { onDelete: 'cascade' }),
    platform: varchar('platform', { length: 32 }).notNull(),
    userId: varchar('user_id', { length: 255 }).notNull(),
    choice: integer('choice').notNull(),
  },
  (t) => [uniqueIndex('raid_votes_voter_idx').on(t.raidId, t.platform, t.userId)],
);

export const panics = pgTable(
  'panics',
  {
    id: serial('id').primaryKey(),
    reason: varchar('reason', { length: 255 }).notNull(),
    /** What was there before, so undo can put it back. Written before anything is changed. */
    snapshot: jsonb('snapshot').$type<Record<string, unknown>>().notNull(),
    warnings: jsonb('warnings').$type<string[]>().default([]).notNull(),
    startedAt: timestamp('started_at', { withTimezone: true }).defaultNow().notNull(),
    endedAt: timestamp('ended_at', { withTimezone: true }),
  },
  () => [
    uniqueIndex('panics_one_active_idx').on(sql`(ended_at IS NULL)`).where(sql`ended_at IS NULL`),
  ],
);

export const panicAccounts = pgTable(
  'panic_accounts',
  {
    id: serial('id').primaryKey(),
    panicId: integer('panic_id')
      .notNull()
      .references(() => panics.id, { onDelete: 'cascade' }),
    platform: varchar('platform', { length: 32 }).notNull(),
    userId: varchar('user_id', { length: 255 }).notNull(),
    username: varchar('username', { length: 255 }).notNull(),
    reason: varchar('reason', { length: 32 }).notNull(), // follow|burst|flood
    removedAt: timestamp('removed_at', { withTimezone: true }),
    removal: varchar('removal', { length: 8 }), // timeout|ban: what Croft did, so it can lift it
    pending: varchar('pending', { length: 8 }), // timeout|ban|lift still to be done
    error: text('error'),
  },
  (t) => [uniqueIndex('panic_accounts_user_idx').on(t.panicId, t.platform, t.userId)],
);

/** Only VIPs Croft gave itself are ever in here, so only those can be taken away. */
export const tempVips = pgTable(
  'temp_vips',
  {
    id: serial('id').primaryKey(),
    userId: varchar('user_id', { length: 255 }).notNull(),
    username: varchar('username', { length: 255 }).notNull(),
    status: varchar('status', { length: 16 }).notNull(), // pending|active|removed|revoked
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    /** How to give the viewer their points back if Twitch never gave the VIP. */
    refund: jsonb('refund').$type<Record<string, unknown>>(),
    lastError: text('last_error'),
    grantedAt: timestamp('granted_at', { withTimezone: true }).defaultNow().notNull(),
    endedAt: timestamp('ended_at', { withTimezone: true }),
  },
  (t) => [
    uniqueIndex('temp_vips_one_open_idx').on(t.userId).where(sql`status IN ('pending', 'active')`),
  ],
);

/** Alert box variants: what one alert type looks and sounds like from `minAmount` up. */
export const alertVariants = pgTable('alert_variants', {
  id: serial('id').primaryKey(),
  eventType: varchar('event_type', { length: 32 }).notNull(),
  name: varchar('name', { length: 80 }).notNull(),
  minAmount: real('min_amount').default(0).notNull(),
  enabled: boolean('enabled').default(true).notNull(),
  config: jsonb('config').$type<Record<string, unknown>>().notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

/** Shoutout cards waiting for the overlay, one playing at a time. */
export const shoutoutQueue = pgTable(
  'shoutout_queue',
  {
    id: serial('id').primaryKey(),
    platform: varchar('platform', { length: 32 }).notNull(),
    login: varchar('login', { length: 255 }).notNull(),
    displayName: varchar('display_name', { length: 255 }).notNull(),
    avatarUrl: text('avatar_url'),
    reason: varchar('reason', { length: 16 }).notNull(), // 'raid' | 'friend' | 'manual'
    status: varchar('status', { length: 16 }).default('queued').notNull(), // 'queued' | 'playing' | 'done'
    /** What the overlay shows, filled in when the card starts. */
    card: jsonb('card').$type<Record<string, unknown>>(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    startedAt: timestamp('started_at', { withTimezone: true }),
  },
  (t) => [index('shoutout_queue_status_idx').on(t.status, t.id)],
);

/** Streamer friends, shouted out on their first message of a stream. */
export const shoutoutFriends = pgTable(
  'shoutout_friends',
  {
    id: serial('id').primaryKey(),
    platform: varchar('platform', { length: 32 }).notNull(),
    userId: varchar('user_id', { length: 255 }).notNull(),
    username: varchar('username', { length: 255 }).notNull(),
    displayName: varchar('display_name', { length: 255 }).notNull(),
  },
  (t) => [uniqueIndex('shoutout_friends_platform_user_idx').on(t.platform, t.userId)],
);

// --- Viewer features: check-in, lurk, watch time, viewer of the month, walk-ons ---

export const viewerCheckins = pgTable(
  'viewer_checkins',
  {
    id: serial('id').primaryKey(),
    platform: varchar('platform', { length: 32 }).notNull(),
    userId: varchar('user_id', { length: 255 }).notNull(),
    username: varchar('username', { length: 255 }).notNull(),
    streak: integer('streak').default(0).notNull(),
    bestStreak: integer('best_streak').default(0).notNull(),
    total: integer('total').default(0).notNull(),
    lastCheckinAt: timestamp('last_checkin_at', { withTimezone: true }),
  },
  (t) => [uniqueIndex('viewer_checkins_platform_user_idx').on(t.platform, t.userId)],
);

export const viewerLurkers = pgTable(
  'viewer_lurkers',
  {
    id: serial('id').primaryKey(),
    platform: varchar('platform', { length: 32 }).notNull(),
    userId: varchar('user_id', { length: 255 }).notNull(),
    username: varchar('username', { length: 255 }).notNull(),
    since: timestamp('since', { withTimezone: true }).notNull(),
    /** False for a hidden viewer: still welcomed back, never listed on screen. */
    onScreen: boolean('on_screen').default(true).notNull(),
  },
  (t) => [uniqueIndex('viewer_lurkers_platform_user_idx').on(t.platform, t.userId)],
);

/** Minutes a viewer was seen present; one per watch-time tick. */
export const viewerWatchTime = pgTable(
  'viewer_watch_time',
  {
    id: serial('id').primaryKey(),
    platform: varchar('platform', { length: 32 }).notNull(),
    userId: varchar('user_id', { length: 255 }).notNull(),
    minutes: bigint('minutes', { mode: 'number' }).default(0).notNull(),
  },
  (t) => [uniqueIndex('viewer_watch_time_platform_user_idx').on(t.platform, t.userId)],
);

/** Watch minutes and watch points per Pacific-time month ('YYYY-MM'). */
export const viewerMonthStats = pgTable(
  'viewer_month_stats',
  {
    id: serial('id').primaryKey(),
    month: varchar('month', { length: 7 }).notNull(),
    platform: varchar('platform', { length: 32 }).notNull(),
    userId: varchar('user_id', { length: 255 }).notNull(),
    username: varchar('username', { length: 255 }).notNull(),
    minutes: integer('minutes').default(0).notNull(),
    points: integer('points').default(0).notNull(),
  },
  (t) => [uniqueIndex('viewer_month_stats_month_user_idx').on(t.month, t.platform, t.userId)],
);

export const viewerWalkons = pgTable(
  'viewer_walkons',
  {
    id: serial('id').primaryKey(),
    platform: varchar('platform', { length: 32 }).notNull(),
    /** The platform's own id: names change, and YouTube's user name is a channel id. */
    userId: varchar('user_id', { length: 255 }).notNull(),
    displayName: varchar('display_name', { length: 255 }).notNull(),
    greeting: varchar('greeting', { length: 200 }).notNull().default(''),
    /** Asset file names from overlay_assets, or ''. */
    soundFile: varchar('sound_file', { length: 64 }).notNull().default(''),
    imageFile: varchar('image_file', { length: 64 }).notNull().default(''),
    sayInChat: boolean('say_in_chat').default(false).notNull(),
    lastPlayedAt: timestamp('last_played_at', { withTimezone: true }),
  },
  (t) => [uniqueIndex('viewer_walkons_platform_user_idx').on(t.platform, t.userId)],
);

/**
 * Everyone Croft has seen, one row each; rememberViewers (viewer-presence.ts) is the only writer.
 * The panic button asks firstSeenAt and privileged (who is a stranger), the pickers and viewer
 * lists ask the names.
 */
export const seenViewers = pgTable(
  'seen_viewers',
  {
    id: serial('id').primaryKey(),
    platform: varchar('platform', { length: 32 }).notNull(),
    userId: varchar('user_id', { length: 255 }).notNull(),
    username: varchar('username', { length: 255 }).notNull(),
    /** NULL when the platform gave no user id (userId is then the user name): not to be picked. */
    displayName: varchar('display_name', { length: 255 }),
    /** Never moved: seen for the first time during a wave is not "known". */
    firstSeenAt: timestamp('first_seen_at', { withTimezone: true }).defaultNow().notNull(),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).defaultNow().notNull(),
    privileged: boolean('privileged').default(false).notNull(), // sub, VIP, mod or supporter
  },
  (t) => [uniqueIndex('seen_viewers_platform_user_idx').on(t.platform, t.userId)],
);

// --- Info overlays: support ledger, subathon, goals, screen countdown (STREAM-29/46/47/49) ---

/** One row per follow or support event, keyed by the platform's own message or event id where it
 * has one, so a re-read or redelivery counts once. The subathon clock, goals, event list and labels
 * are all driven from this. */
export const supportEvents = pgTable(
  'support_events',
  {
    id: serial('id').primaryKey(),
    eventId: varchar('event_id', { length: 255 }).notNull().unique(),
    platform: varchar('platform', { length: 32 }).notNull(),
    // 'follow' | 'sub' | 'gift_sub' | 'bits' | 'superchat' | 'tip' | 'coins' | 'raid'
    kind: varchar('kind', { length: 16 }).notNull(),
    userId: varchar('user_id', { length: 255 }).notNull(),
    username: varchar('username', { length: 255 }).notNull(),
    displayName: varchar('display_name', { length: 255 }).notNull(),
    /** Subs, bits, coins or raid viewers, depending on kind. */
    quantity: integer('quantity').default(1).notNull(),
    tier: varchar('tier', { length: 16 }),
    /** Tips and superchats, in the tip cup's unit. */
    money: real('money').default(0).notNull(),
    hidden: boolean('hidden').default(false).notNull(),
    /** Set by a timeout: off screen until then. */
    hiddenUntil: timestamp('hidden_until', { withTimezone: true }),
    /** A tip or superchat in a currency with no conversion rate; its money is 0. */
    unratedCurrency: varchar('unrated_currency', { length: 8 }),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull(),
  },
  (t) => [index('support_events_kind_idx').on(t.kind, t.id)],
);

/** Single row (id 1). While running the clock is `endsAt`; while paused it is `remainingMs`. */
export const subathonState = pgTable('subathon_state', {
  id: integer('id').primaryKey(),
  status: varchar('status', { length: 16 }).default('idle').notNull(), // 'idle' | 'running' | 'paused'
  endsAt: timestamp('ends_at', { withTimezone: true }),
  remainingMs: bigint('remaining_ms', { mode: 'number' }).default(0).notNull(),
  /** Starting time plus everything added since; the maximum length caps this. */
  grantedMs: bigint('granted_ms', { mode: 'number' }).default(0).notNull(),
  startedAt: timestamp('started_at', { withTimezone: true }),
  /** Earned time that does not yet make a whole second (small TikTok gifts add up). */
  carryMs: doublePrecision('carry_ms').default(0).notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

/** A row exists while a goal is switched on: what it counts from and how far it has moved. */
export const goalState = pgTable('goal_state', {
  kind: varchar('kind', { length: 16 }).primaryKey(), // 'follow' | 'sub' | 'bits' | 'tip'
  /** Only support_events rows after this id count. */
  afterId: integer('after_id').default(0).notNull(),
  moves: integer('moves').default(0).notNull(),
  completedAt: timestamp('completed_at', { withTimezone: true }),
});

/** Single row (id 1): the countdown on the starting-soon / BRB / ending screens. */
export const screenCountdown = pgTable('screen_countdown', {
  id: integer('id').primaryKey(),
  endsAt: timestamp('ends_at', { withTimezone: true }),
});

/** Support already added to the tip cup, by the same key as support_events.event_id. */
export const countedEvents = pgTable('counted_events', {
  key: varchar('key', { length: 255 }).primaryKey(),
  countedAt: timestamp('counted_at', { withTimezone: true }).defaultNow().notNull(),
});

// --- Chat features: highlight, Q&A, own badges, pixel canvas (STREAM-48/53/54/58) ---

/** A short rolling buffer of chat (capped by count and age) so a message can be picked for the
 * highlight overlay. Not the opt-in chat log: deleted and timed-out messages are removed. */
export const chatRecent = pgTable(
  'chat_recent',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    platform: varchar('platform', { length: 32 }).notNull(),
    messageId: varchar('message_id', { length: 255 }),
    userId: varchar('user_id', { length: 255 }).notNull(),
    username: varchar('username', { length: 255 }).notNull(),
    displayName: varchar('display_name', { length: 255 }).notNull(),
    content: text('content').notNull(),
    userLevel: varchar('user_level', { length: 16 }).default('everyone').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index('chat_recent_created_idx').on(t.createdAt)],
);

/** What the highlight overlay shows now. Singleton (id 1); no row means nothing is shown. */
export const highlightState = pgTable('highlight_state', {
  id: integer('id').primaryKey(),
  kind: varchar('kind', { length: 16 }).notNull(), // 'message' | 'question'
  platform: varchar('platform', { length: 32 }).notNull(),
  messageId: varchar('message_id', { length: 255 }),
  userId: varchar('user_id', { length: 255 }).notNull(),
  displayName: varchar('display_name', { length: 255 }).notNull(),
  content: text('content').notNull(),
  questionId: integer('question_id'),
  shownAt: timestamp('shown_at', { withTimezone: true }).defaultNow().notNull(),
});

export const qnaQuestions = pgTable(
  'qna_questions',
  {
    id: serial('id').primaryKey(),
    platform: varchar('platform', { length: 32 }).notNull(),
    messageId: varchar('message_id', { length: 255 }),
    userId: varchar('user_id', { length: 255 }).notNull(),
    username: varchar('username', { length: 255 }).notNull(),
    displayName: varchar('display_name', { length: 255 }).notNull(),
    content: text('content').notNull(),
    /** The asker's level when asked: automod judges the question by it again when it is shown. */
    userLevel: varchar('user_level', { length: 16 }).default('everyone').notNull(),
    // 'queued' | 'showing' | 'done' | 'blocked' (automod refused to show it)
    status: varchar('status', { length: 16 }).default('queued').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index('qna_questions_status_idx').on(t.status, t.createdAt)],
);

export const chatBadges = pgTable('chat_badges', {
  id: serial('id').primaryKey(),
  name: varchar('name', { length: 40 }).notNull().unique(),
  symbol: varchar('symbol', { length: 16 }).default('star').notNull(),
  colour: varchar('colour', { length: 7 }).default('#38bdf8').notNull(),
  /** Uploaded image asset (file name), used instead of the symbol when set. */
  image: varchar('image', { length: 255 }),
});

export const chatBadgeGrants = pgTable(
  'chat_badge_grants',
  {
    id: serial('id').primaryKey(),
    badgeId: integer('badge_id')
      .references(() => chatBadges.id, { onDelete: 'cascade' })
      .notNull(),
    platform: varchar('platform', { length: 32 }).notNull(),
    /** Lower-cased username (YouTube: channel id). */
    username: varchar('username', { length: 255 }).notNull(),
  },
  (t) => [uniqueIndex('chat_badge_grants_unique_idx').on(t.badgeId, t.platform, t.username)],
);

export const pixelCanvas = pgTable(
  'pixel_canvas',
  {
    x: integer('x').notNull(),
    y: integer('y').notNull(),
    colour: varchar('colour', { length: 7 }).notNull(),
    platform: varchar('platform', { length: 32 }).notNull(),
    userId: varchar('user_id', { length: 255 }).notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [uniqueIndex('pixel_canvas_xy_idx').on(t.x, t.y)],
);

/** What moderators removed from chat, so a later reply cannot bring it back on screen. */
export const chatRemoved = pgTable(
  'chat_removed',
  {
    id: serial('id').primaryKey(),
    platform: varchar('platform', { length: 32 }).notNull(),
    /** 'message' (ref = message id) | 'user' (ref = user id) | 'all' (ref = '') */
    kind: varchar('kind', { length: 8 }).notNull(),
    ref: varchar('ref', { length: 255 }).notNull(),
    removedAt: timestamp('removed_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index('chat_removed_ref_idx').on(t.platform, t.kind, t.ref)],
);

/** Where an OBS source was before a screen toy moved it; the row stays until it is back. */
export const obsToyRestores = pgTable(
  'obs_toy_restores',
  {
    sceneName: varchar('scene_name', { length: 255 }).notNull(),
    sourceName: varchar('source_name', { length: 255 }).notNull(),
    transform: jsonb('transform').$type<Record<string, number>>().notNull(),
  },
  (t) => [uniqueIndex('obs_toy_restores_source_idx').on(t.sceneName, t.sourceName)],
);

// --- Captions, translation, now playing and room lights ---
// Singletons (id = 1), like the other config tables.

/** Words the streamer says and the action they run (packages/shared/src/voice.ts). */
export const voiceTriggers = pgTable('voice_triggers', {
  id: serial('id').primaryKey(),
  name: varchar('name', { length: 100 }).notNull(),
  enabled: boolean('enabled').default(true).notNull(),
  /** 'anywhere' | 'word' | 'exact' */
  mode: varchar('mode', { length: 16 }).notNull(),
  words: jsonb('words').$type<Array<{ value: string; forms: string[] }>>().notNull(),
  /** Never counted, nor any word inside them. */
  exceptions: jsonb('exceptions').$type<string[]>().default([]).notNull(),
  cooldownSeconds: integer('cooldown_seconds').default(0).notNull(),
  actionId: integer('action_id').references(() => actions.id, { onDelete: 'set null' }),
});

export const speechConfig = pgTable('speech_config', {
  id: integer('id').primaryKey(),
  settings: jsonb('settings').$type<Record<string, unknown>>().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

/** Secrets inside `settings` and `spotifyRefreshToken` are encrypted (shared/crypto). */
export const nowPlayingConfig = pgTable('now_playing_config', {
  id: integer('id').primaryKey(),
  settings: jsonb('settings').$type<Record<string, unknown>>().notNull(),
  spotifyRefreshToken: text('spotify_refresh_token'),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

export const nowPlayingState = pgTable('now_playing_state', {
  id: integer('id').primaryKey(),
  track: jsonb('track').$type<Record<string, unknown>>().notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
});

/** What the lights looked like before an effect; present only while one has to be undone. */
export const lightSnapshots = pgTable('light_snapshots', {
  id: integer('id').primaryKey(),
  lights: jsonb('lights').$type<unknown[]>().notNull(),
  takenAt: timestamp('taken_at', { withTimezone: true }).notNull(),
  restoreAt: timestamp('restore_at', { withTimezone: true }).notNull(),
});

// --- Outside world: one title everywhere, go-live posts, Discord mirror (STREAM-20/34/40) ---

/** One row per platform for each title push from the dashboard or an action step. */
export const streamTitleResults = pgTable(
  'stream_title_results',
  {
    id: serial('id').primaryKey(),
    batchId: varchar('batch_id', { length: 64 }).notNull(),
    platform: varchar('platform', { length: 32 }).notNull(),
    title: varchar('title', { length: 255 }).notNull(),
    status: varchar('status', { length: 16 }).notNull(), // 'pending' | 'ok' | 'failed' | 'unsupported'
    detail: text('detail'),
    data: jsonb('data').$type<Record<string, unknown>>(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [uniqueIndex('stream_title_results_batch_platform_idx').on(t.batchId, t.platform)],
);

/** What each platform last reported about the stream, for the go-live post. */
export const goLivePlatforms = pgTable('go_live_platforms', {
  platform: varchar('platform', { length: 32 }).primaryKey(),
  live: boolean('live').notNull().default(false),
  title: text('title'),
  category: text('category'),
  url: text('url'),
  /** When the platform says this stream began, if it says. */
  startedAt: timestamp('started_at', { withTimezone: true }),
  onlineAt: timestamp('online_at', { withTimezone: true }),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

/** One post per network per broadcast. `closedAt` null = the broadcast is still running. */
export const goLivePosts = pgTable(
  'go_live_posts',
  {
    id: serial('id').primaryKey(),
    broadcastId: varchar('broadcast_id', { length: 64 }).notNull(),
    network: varchar('network', { length: 32 }).notNull(), // 'bluesky' | 'mastodon'
    // 'pending' | 'posted' | 'ended' | 'failed' | 'cancelled'
    status: varchar('status', { length: 16 }).notNull(),
    dueAt: timestamp('due_at', { withTimezone: true }).notNull(),
    attempts: integer('attempts').notNull().default(0),
    recordKey: varchar('record_key', { length: 64 }),
    remoteId: text('remote_id'),
    text: text('text'),
    link: text('link'),
    detail: text('detail'),
    offlineSince: timestamp('offline_since', { withTimezone: true }),
    closedAt: timestamp('closed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [uniqueIndex('go_live_posts_broadcast_network_idx').on(t.broadcastId, t.network)],
);

/** Outbox for the Discord mirror: written when an event arrives, marked once Discord took it. */
export const discordMirrorLines = pgTable(
  'discord_mirror_lines',
  {
    id: serial('id').primaryKey(),
    eventId: varchar('event_id', { length: 64 }).notNull().unique(),
    dedupeKey: text('dedupe_key'),
    line: text('line').notNull(),
    platform: varchar('platform', { length: 32 }),
    /** Who the line is about, so that a ban or deletion can find it. */
    userId: varchar('user_id', { length: 255 }),
    username: varchar('username', { length: 255 }),
    /** The platform's id of a chat message. */
    messageId: varchar('message_id', { length: 255 }),
    /** The Discord message the line went out in. */
    discordMessageId: varchar('discord_message_id', { length: 32 }),
    editPending: boolean('edit_pending').default(false).notNull(),
    /** Times Discord refused a message holding this line. */
    refusals: integer('refusals').default(0).notNull(),
    sentAt: timestamp('sent_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index('discord_mirror_lines_unsent_idx').on(t.sentAt, t.id)],
);

// --- Game effects (STREAM-55, STREAM-56, STREAM-57; docs/features/game-effects.md) ---
//
// guest_channels and the guest columns below are not tenant scoping (see the top of this file): the
// install still has one owner. A guest is somebody whose chat may join in for one session.

/** Singleton (id 1). Everything is off until the streamer switches it on. */
export const gameEffectSettings = pgTable('game_effect_settings', {
  id: serial('id').primaryKey(),
  enabled: boolean('enabled').default(false).notNull(),
  paused: boolean('paused').default(false).notNull(),
  allowOffline: boolean('allow_offline').default(false).notNull(),
  activeGameId: integer('active_game_id'),
  /** Who an effect hits when a guest is playing along: 'me' | 'guest' | 'both'. */
  target: varchar('target', { length: 8 }).default('me').notNull(),
  maxParallel: integer('max_parallel').default(3).notNull(),
  maxQueue: integer('max_queue').default(50).notNull(),
  maxWaitSeconds: integer('max_wait_seconds').default(900).notNull(),
  /** Loyalty points for money we cannot give back. */
  pointsPerBit: real('points_per_bit').default(1).notNull(),
  pointsPerTip: real('points_per_tip').default(100).notNull(),
  pointsPerSub: integer('points_per_sub').default(500).notNull(),
  chatReplies: boolean('chat_replies').default(true).notNull(),
  /** Public address of public-api, for the viewer menu and guest invite links. */
  publicUrl: text('public_url'),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

export const gameEffectGames = pgTable('game_effect_games', {
  id: serial('id').primaryKey(),
  packId: varchar('pack_id', { length: 64 }).notNull(),
  name: varchar('name', { length: 100 }).notNull(),
  connector: varchar('connector', { length: 16 }).notNull(), // 'minecraft'|'rcon'|'mod'|'keys'
  /** For 'rcon': the name of the server in the rcon integration's config. */
  connectorRef: varchar('connector_ref', { length: 100 }),
  playerName: varchar('player_name', { length: 64 }),
  /** SHA-256 of the token a mod or the key press helper connects with. */
  linkTokenHash: varchar('link_token_hash', { length: 64 }).unique(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

export const gameEffects = pgTable(
  'game_effects',
  {
    id: serial('id').primaryKey(),
    gameId: integer('game_id')
      .references(() => gameEffectGames.id, { onDelete: 'cascade' })
      .notNull(),
    key: varchar('key', { length: 32 }).notNull(),
    name: varchar('name', { length: 60 }).notNull(),
    description: varchar('description', { length: 200 }).default('').notNull(),
    kind: varchar('kind', { length: 8 }).default('neutral').notNull(), // 'good'|'bad'|'neutral'
    enabled: boolean('enabled').default(true).notNull(),
    // How it can be paid. Null = not with this.
    pricePoints: integer('price_points'),
    priceBits: integer('price_bits'),
    priceTip: real('price_tip'),
    /** Twitch channel point reward with this title. */
    rewardTitle: varchar('reward_title', { length: 100 }),
    /** TikTok gift with this name. */
    giftName: varchar('gift_name', { length: 100 }),
    onSub: boolean('on_sub').default(false).notNull(),
    onGiftSubs: integer('on_gift_subs'),
    cooldownSeconds: integer('cooldown_seconds').default(0).notNull(),
    durationSeconds: integer('duration_seconds').default(0).notNull(),
    /** Per viewer per stream. Null = no limit. */
    viewerLimit: integer('viewer_limit'),
    minLevel: varchar('min_level', { length: 16 }).default('everyone').notNull(),
    guestAllowed: boolean('guest_allowed').default(true).notNull(),
    /** The streamer's own values for the effect's params. */
    values: jsonb('values').$type<Record<string, unknown>>().default({}).notNull(),
    /** Null = the definition comes from the pack in code, so upgrades can fix it. */
    definition: jsonb('definition').$type<Record<string, unknown>>(),
  },
  (t) => [uniqueIndex('game_effects_game_key_idx').on(t.gameId, t.key)],
);

/** Another streamer whose chat joins in. The row, its sign-in and its requests are deleted when the
 * session ends, unless `regular`. */
export const guestChannels = pgTable('guest_channels', {
  id: serial('id').primaryKey(),
  login: varchar('login', { length: 50 }).notNull().unique(),
  displayName: varchar('display_name', { length: 100 }),
  twitchUserId: varchar('twitch_user_id', { length: 64 }),
  /** The guest's name in the game, for effects that hit the guest. */
  playerName: varchar('player_name', { length: 64 }),
  regular: boolean('regular').default(false).notNull(),
  active: boolean('active').default(true).notNull(),
  /** The session is over: the sign-in is revoked and the row goes once nothing of it is running. */
  removing: boolean('removing').default(false).notNull(),
  endedAt: timestamp('ended_at', { withTimezone: true }),
  /** True once we were live while this session was on; going offline after that ends it. */
  seenLive: boolean('seen_live').default(false).notNull(),
  // Single-use invite; only hashes are stored.
  inviteHash: varchar('invite_hash', { length: 64 }).unique(),
  inviteExpiresAt: timestamp('invite_expires_at', { withTimezone: true }),
  /** The guest's own page, where they can stop sharing. */
  manageHash: varchar('manage_hash', { length: 64 }).unique(),
  // Encrypted, like platform_accounts.
  accessToken: text('access_token'),
  refreshToken: text('refresh_token'),
  /** Why the sign-in stopped working, for the dashboard. */
  signInError: varchar('sign_in_error', { length: 200 }),
  startedAt: timestamp('started_at', { withTimezone: true }).defaultNow().notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

/** One row per effect somebody asked for, from paying to undoing. The queue is the rows with status
 * 'queued'. Everything a restart needs to carry on is in here. */
export const gameEffectRequests = pgTable(
  'game_effect_requests',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    effectId: integer('effect_id')
      .references(() => gameEffects.id, { onDelete: 'cascade' })
      .notNull(),
    gameId: integer('game_id').notNull(),
    effectName: varchar('effect_name', { length: 60 }).notNull(),
    kind: varchar('kind', { length: 8 }).notNull(),
    // 'requested'|'paid'|'queued'|'running'|'done'|'failed'|'refunded'
    status: varchar('status', { length: 16 }).notNull(),
    // 'points'|'channel_points'|'bits'|'tip'|'gift'|'sub'|'gift_sub'|'free'|'test'
    method: varchar('method', { length: 16 }).notNull(),
    /** What was paid with, e.g. a chat message id. Unique, so nothing is paid or run twice. */
    paymentRef: varchar('payment_ref', { length: 200 }).notNull().unique(),
    paidAmount: real('paid_amount').default(0).notNull(),
    platform: varchar('platform', { length: 32 }).notNull(),
    userId: varchar('user_id', { length: 255 }).notNull(),
    username: varchar('username', { length: 255 }).notNull(),
    /** Name that is safe to show (checked against the automod word rules). */
    shownName: varchar('shown_name', { length: 64 }).notNull(),
    guestId: integer('guest_id').references(() => guestChannels.id, { onDelete: 'cascade' }),
    /** Where a chat answer has to go (YouTube needs ids from the original event). */
    replyTo: jsonb('reply_to').$type<Record<string, unknown>>().default({}).notNull(),
    params: jsonb('params').$type<Record<string, string | number>>().default({}).notNull(),
    durationSeconds: integer('duration_seconds').default(0).notNull(),
    /** The group this blocks while it is on. */
    groupKey: varchar('group_key', { length: 64 }).notNull(),
    /** What was decided at the start: which effect a random one became, and which players it hits. */
    plan: jsonb('plan').$type<Record<string, unknown>>(),
    /** The real operation to undo it, stored before the effect is started. */
    undo: jsonb('undo').$type<Record<string, unknown>>(),
    // 'none' | 'stored' (effect may be on) | 'due' | 'done'
    undoState: varchar('undo_state', { length: 8 }).default('none').notNull(),
    undoTries: integer('undo_tries').default(0).notNull(),
    undoAfter: timestamp('undo_after', { withTimezone: true }),
    // The operation in flight, if any.
    phase: varchar('phase', { length: 8 }), // 'capture'|'apply'|'undo'
    opId: varchar('op_id', { length: 64 }),
    opSentAt: timestamp('op_sent_at', { withTimezone: true }),
    error: varchar('error', { length: 300 }),
    refundState: varchar('refund_state', { length: 8 }).default('none').notNull(), // 'none'|'pending'|'sent'|'done'
    /** 'points' | 'channel_points' | 'points_instead' */
    refundKind: varchar('refund_kind', { length: 16 }),
    refundPoints: integer('refund_points'),
    refundOpId: varchar('refund_op_id', { length: 64 }),
    refundAt: timestamp('refund_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    paidAt: timestamp('paid_at', { withTimezone: true }),
    queuedAt: timestamp('queued_at', { withTimezone: true }),
    startedAt: timestamp('started_at', { withTimezone: true }),
    endsAt: timestamp('ends_at', { withTimezone: true }),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
    refundedAt: timestamp('refunded_at', { withTimezone: true }),
  },
  (t) => [
    index('game_effect_requests_status_idx').on(t.status),
    index('game_effect_requests_effect_created_idx').on(t.effectId, t.createdAt),
    index('game_effect_requests_viewer_idx').on(t.platform, t.userId, t.createdAt),
  ],
);

/** Viewers who were banned or timed out: they cannot request effects, also not from the web menu. */
export const gameEffectBlocks = pgTable(
  'game_effect_blocks',
  {
    id: serial('id').primaryKey(),
    platform: varchar('platform', { length: 32 }).notNull(),
    userId: varchar('user_id', { length: 255 }).notNull(),
    username: varchar('username', { length: 255 }).notNull(),
    /** Null = until lifted in the dashboard. */
    until: timestamp('until', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [uniqueIndex('game_effect_blocks_viewer_idx').on(t.platform, t.userId)],
);
