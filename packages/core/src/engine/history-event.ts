/**
 * What run history may keep of the event behind a run. Viewer names, chat text and event data are
 * kept only when the Settings page's logging switches would log that event anyway.
 */
import type { Database } from '@streamtool/db';
import type { StreamEvent } from '@streamtool/shared';
import { isLoggableEvent } from '../event-log.js';
import { getLoggingSettings } from '../repo/settings.js';
import { redact } from './redact.js';
import type { TraceEntry } from './runs.js';

export const NOT_STORED = 'details not stored (logging is off)';

/** Runs started by core or the operator, with no viewer behind them. */
const SYSTEM_SOURCES = new Set(['scheduler', 'test-fire', 'ws-client']);
const CHAT_TYPES = new Set(['chat.message', 'chat.command', 'chat.first_message']);

export async function keepsContent(db: Database, event: StreamEvent): Promise<boolean> {
  if (event.platform === 'internal' && SYSTEM_SOURCES.has(event.source.userId)) return true;
  const settings = await getLoggingSettings(db);
  if (CHAT_TYPES.has(event.type)) return settings.chatLoggingEnabled;
  return isLoggableEvent(event.type) && settings.eventLoggingEnabled;
}

/** `private`: nothing about the viewer is kept. `partial`: something was redacted or cut off. */
export function storedEvent(event: StreamEvent, keep: boolean): Record<string, unknown> {
  const { raw: _raw, ...rest } = event;
  if (!keep) {
    // The id is random; it is what tells that this event already had its run.
    return { id: event.id, type: event.type, platform: event.platform, private: true };
  }
  const clean = redact(rest) as Record<string, unknown>;
  return JSON.stringify(clean) === JSON.stringify(rest) ? clean : { ...clean, partial: true };
}

/** Which step ran and whether it worked; no values, notes or error texts. */
export function privateTrace(steps: TraceEntry[]): TraceEntry[] {
  return steps.map(({ stepType, ok, level, error }) => ({
    stepType,
    params: {},
    ok,
    level,
    ...(error ? { error: NOT_STORED } : {}),
  }));
}

/** Why a stored event cannot be run again, or null when it is complete. */
export function missingForRerun(event: Record<string, unknown>): string | null {
  if (event.private) return 'its viewer details were not stored (logging is off)';
  if (event.partial) return 'some of its values were removed before it was stored';
  return null;
}
