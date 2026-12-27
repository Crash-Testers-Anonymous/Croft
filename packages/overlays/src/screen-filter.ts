/**
 * Keeps chat messages that automod would act on off the stream screens. broadcastStreamEvent is
 * synchronous, so the rules are polled (like alerts-gate.ts). Until they have been read once,
 * no chat is shown.
 */
import { automodRules, type Database } from '@streamtool/db';
import {
  type AutomodMatchRule,
  createLogger,
  findTrippedRule,
  type StreamEvent,
  type UserLevel,
} from '@streamtool/shared';
import { eq } from 'drizzle-orm';
import { isBlockedName } from './name-filter.js';

const log = createLogger('overlays');
const REFRESH_INTERVAL_MS = 5_000;

let rules: AutomodMatchRule[] | null = null;

export function setScreenRules(next: AutomodMatchRule[] | null): void {
  rules = next;
}

/** What the screens get for an event, or null. A deleted YouTube message is named
 * `deletedMessageId`; the screens' script knows `messageId`. */
export function toScreenEvent(event: StreamEvent): StreamEvent | null {
  if (!isShownOnScreens(event)) return null;
  const { deletedMessageId } = event.data;
  return event.type === 'message.delete' && deletedMessageId
    ? { ...event, data: { ...event.data, messageId: deletedMessageId } }
    : event;
}

export function isShownOnScreens(event: StreamEvent): boolean {
  if (event.type !== 'chat.message') return true;
  if (!rules) return false;
  const data = event.data as { text?: unknown; userLevel?: UserLevel; emoteOffsets?: unknown };
  if (typeof data.text !== 'string') return false;
  const words = rules.flatMap((r) =>
    r.ruleType === 'word' && r.pattern ? [r.pattern.toLowerCase()] : [],
  );
  if (isBlockedName(words, event.source.displayName, event.source.username)) return false;
  const level = data.userLevel ?? 'everyone';
  return level === 'broadcaster' || !findTrippedRule(data.text, rules, level, data.emoteOffsets);
}

export function startScreenFilterPolling(db: Database): NodeJS.Timeout {
  const refresh = async () => {
    try {
      const rows = await db.select().from(automodRules).where(eq(automodRules.enabled, true));
      rules = rows.map((r) => ({ ...r, exemptAtLevel: r.exemptAtLevel as UserLevel }));
    } catch (err) {
      log.error('screen-filter: failed to read automod rules, keeping the last ones', {
        error: err,
      });
    }
  };
  void refresh();
  return setInterval(refresh, REFRESH_INTERVAL_MS);
}
