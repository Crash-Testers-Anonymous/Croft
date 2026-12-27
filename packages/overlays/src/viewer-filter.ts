/**
 * What a viewer may put on screen: blocked users (alert.block_user, kept across restarts) and the
 * streamer's automod rules. Synchronous on the event path, so both are cached and refreshed.
 */
import { alertVariants, automodRules, type Database, variables } from '@streamtool/db';
import {
  type AutomodMatchRule,
  createLogger,
  findTrippedRule,
  type StreamEvent,
  type UserLevel,
} from '@streamtool/shared';
import { and, eq, isNull } from 'drizzle-orm';
import { publicUserId } from './public-ids.js';
import { getSettings } from './settings.js';

const log = createLogger('overlays');
const REFRESH_INTERVAL_MS = 10_000;
const BLOCKED_KEY = 'overlay_blocked_users';
const MAX_BLOCKED = 1000;
const MAX_NAME = 40;
const MAX_TEXT = 300;

/** Overlays that show viewer names or text and go through filterEvent. */
export const FILTERED_OVERLAYS = new Set(['alert-box', 'emote-fx']);

let rules: AutomodMatchRule[] = [];
let blocked = new Set<string>();
/** Counts block changes, so a refresh that read an older list does not put it back. */
let blockChanges = 0;
// The alert box showed viewer text unfiltered before; that stays until the streamer opts in,
// except for alert types that have a variant (those are new).
let filterAllAlerts = false;
let variantTypes = new Set<string>();

export function setFilterState(next: {
  rules?: AutomodMatchRule[];
  blocked?: string[];
  filterAllAlerts?: boolean;
  variantTypes?: string[];
}): void {
  if (next.rules) rules = next.rules;
  if (next.blocked) blocked = new Set(next.blocked);
  if (next.filterAllAlerts !== undefined) filterAllAlerts = next.filterAllAlerts;
  if (next.variantTypes) variantTypes = new Set(next.variantTypes);
}

export const alertTextFiltered = (type: string) => filterAllAlerts || variantTypes.has(type);

/** An id copied from an overlay is the public one, so both forms count. */
export const isBlocked = (userId: string) =>
  blocked.has(userId) || blocked.has(publicUserId(userId));

export function nameAllowed(name: string, level: UserLevel = 'everyone'): boolean {
  if (level === 'broadcaster') return true;
  const words = rules.filter((r) => r.ruleType === 'word');
  return findTrippedRule(name, words, level) === null;
}

export function textAllowed(text: string, level: UserLevel, emoteOffsets?: unknown): boolean {
  if (level === 'broadcaster') return true;
  return findTrippedRule(text, rules, level, emoteOffsets) === null;
}

const TEXT_KEYS = ['message', 'comment', 'text', 'rawText'] as const;

/**
 * null = show nothing. A chat message that trips a rule is dropped; an alert keeps its place but
 * loses the offending text or name.
 */
export function filterEvent(event: StreamEvent, filterText = true): StreamEvent | null {
  const { userId, username } = event.source;
  if (isBlocked(userId || username)) return null;
  if (!filterText) return event;
  const data = event.data as Record<string, unknown>;
  const level = (data.userLevel as UserLevel | undefined) ?? 'everyone';
  const chat = event.type === 'chat.message' || event.type === 'chat.command';

  const clean: Record<string, unknown> = { ...data };
  for (const key of TEXT_KEYS) {
    const text = data[key];
    if (typeof text !== 'string') continue;
    if (!textAllowed(text, level, data.emoteOffsets)) {
      if (chat) return null;
      clean[key] = '';
    } else if (!chat) {
      clean[key] = text.slice(0, MAX_TEXT);
    }
  }

  const name = event.source.displayName.slice(0, MAX_NAME);
  return {
    ...event,
    source: { ...event.source, displayName: nameAllowed(name, level) ? name : 'Someone' },
    data: clean,
  };
}

/** fx.start from core carries the chat line that asked for it; null = do not show at all. */
export function filterFxData(data: Record<string, unknown>): Record<string, unknown> | null {
  if (typeof data.userId === 'string' && isBlocked(data.userId)) return null;
  if (typeof data.text !== 'string') return data;
  const level = (data.userLevel as UserLevel | undefined) ?? 'everyone';
  if (textAllowed(data.text, level, data.emoteOffsets)) {
    return { ...data, text: data.text.slice(0, MAX_TEXT) };
  }
  return null;
}

const blockedRow = and(
  eq(variables.scope, 'global'),
  eq(variables.key, BLOCKED_KEY),
  isNull(variables.userId),
);

let saving: Promise<void> = Promise.resolve();

export async function refreshViewerFilter(db: Database): Promise<void> {
  await saving;
  const changesBefore = blockChanges;
  const [row] = await db.select().from(variables).where(blockedRow).limit(1);
  const variants = await db
    .select({ eventType: alertVariants.eventType })
    .from(alertVariants)
    .where(eq(alertVariants.enabled, true));
  const ruleRows = await db.select().from(automodRules).where(eq(automodRules.enabled, true));
  const next = {
    rules: ruleRows.map((r) => ({ ...r, exemptAtLevel: r.exemptAtLevel as UserLevel })),
    filterAllAlerts: (await getSettings(db, 'alert-box')).filter === true,
    variantTypes: variants.map((v) => v.eventType),
  };
  const list = Array.isArray(row?.value) ? (row.value as string[]) : [];
  setFilterState(changesBefore === blockChanges ? { ...next, blocked: list } : next);
}

/** Takes effect at once and is written in order, so a block then unblock cannot swap. */
export function recordBlock(db: Database, userId: string, block: boolean): Promise<void> {
  blockChanges++;
  if (block) blocked.add(userId);
  else blocked.delete(userId);
  const list = [...blocked].slice(-MAX_BLOCKED);
  saving = saving
    .then(() =>
      db.transaction(async (tx) => {
        // NULL user_id never conflicts in the unique index, so replace instead of upsert.
        await tx.delete(variables).where(blockedRow);
        await tx.insert(variables).values({ scope: 'global', key: BLOCKED_KEY, value: list });
      }),
    )
    .catch((err) => log.error('failed to save blocked users', { error: err }));
  return saving;
}

export async function startViewerFilter(db: Database): Promise<NodeJS.Timeout> {
  const run = () =>
    refreshViewerFilter(db).catch((err) =>
      log.error('viewer filter refresh failed, keeping the last one', { error: err }),
    );
  await run();
  return setInterval(run, REFRESH_INTERVAL_MS);
}
