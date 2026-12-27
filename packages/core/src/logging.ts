/**
 * Chat/event log write path — the "wire it up" half of DB6 (chatMessages
 * and events tables were modeled but never written to; see schema.ts's
 * comments above each). One entry point, logInboundEvent, called from every
 * inbound StreamEvent in index.ts's subscribeToEvents handler, same as
 * handleInboundEvent's action-trigger matching.
 *
 * Both writers are opt-in, gated by repo.ts's getLoggingSettings (backed by
 * the Dashboard's Settings page — see chatLoggingEnabled/eventLoggingEnabled
 * in the `integrations` row named 'dashboard-settings'). Each kind of write is a
 * part of its own (docs/redis-streams-migration.md section 4), so a failure here is
 * tried again and does not touch action-trigger processing.
 */
import type { Database } from '@streamtool/db';
import { createLogger, directParts, type EventParts, type StreamEvent } from '@streamtool/shared';
import { isLoggableEvent } from './event-log.js';
import * as repo from './repo.js';
import { trackSeenViewer } from './viewer/presence.js';
import * as batcher from './write-batcher.js';

const log = createLogger('core').child({ module: 'logging' });

// Any event type carrying a real, identifiable viewer counts as "still here" — refreshes an
// already-known active_viewers row's lastSeenAt (see repo.ts's touchActiveViewer). This is what
// keeps a genuinely-present viewer from being pruned as stale between viewer.join and whenever
// (if ever) their platform sends a viewer.leave — see scheduler.ts's PRESENCE_STALE_MS.
const PRESENCE_REFRESH_EVENT_TYPES: ReadonlySet<StreamEvent['type']> = new Set([
  'chat.message',
  'chat.command',
  'follow',
  'subscribe',
  'subscribe.gift',
  'subscribe.milestone',
  'cheer',
  'superchat',
  'gift',
  'donation',
  'redeem',
  'like',
  'share',
]);

// In-memory cache of each platform's currently-open stream_sessions id, so the hot chat-message
// path (one write per chat message when logging is enabled) doesn't do an extra SELECT per
// message just to find its session — only stream.online/offline (rare) touch the DB for this.
// `undefined` = not yet resolved this process, `null` = resolved and no session is open.
const openSessionIdByPlatform = new Map<string, number | null>();

const newestHandled = new Map<string, number>();

/** True for a redelivered event when a newer one about the same thing was handled in between. */
export function isOvertaken(about: string, event: StreamEvent, redelivered: boolean): boolean {
  const at = Date.parse(event.timestamp) || 0;
  const newest = newestHandled.get(about) ?? 0;
  if (at > newest) newestHandled.set(about, at);
  return redelivered && at < newest;
}

async function resolveOpenSessionId(db: Database, platform: string): Promise<number | null> {
  const cached = openSessionIdByPlatform.get(platform);
  if (cached !== undefined) return cached;
  // Cache miss — e.g. a session was already open before this core process started (a restart
  // mid-stream). Falls back to one DB read, then caches the result either way.
  const resolved = await repo.getOpenSessionId(db, platform);
  openSessionIdByPlatform.set(platform, resolved);
  return resolved;
}

async function handleStreamOnline(db: Database, platform: string): Promise<void> {
  const id = await repo.startStreamSession(db, platform);
  openSessionIdByPlatform.set(platform, id);
}

async function handleStreamOffline(db: Database, platform: string): Promise<void> {
  await repo.endStreamSession(db, platform);
  openSessionIdByPlatform.set(platform, null);
}

/** Active-viewer presence for watch-time loyalty accrual (see scheduler.ts's startWatchTimeLoop). */
async function trackViewerPresence(event: StreamEvent, db: Database): Promise<void> {
  // A failure here must not stop the presence bookkeeping below.
  let seenError: unknown;
  const isBot = await trackSeenViewer(db, event).catch((err) => {
    seenError = err;
    return false;
  });
  if (isBot) return;
  if (event.type === 'viewer.join' && event.source.userId) {
    await repo.upsertActiveViewer(db, event.platform, event.source.userId, event.source.username);
  } else if (event.type === 'viewer.leave' && event.source.userId) {
    await repo.removeActiveViewer(db, event.platform, event.source.userId);
  } else if (PRESENCE_REFRESH_EVENT_TYPES.has(event.type) && event.source.userId) {
    // H3 in the engineering review: this fires on nearly every chat message (see
    // PRESENCE_REFRESH_EVENT_TYPES above), previously a synchronous per-message UPDATE —
    // buffered and flushed in bulk by write-batcher.ts instead. Not awaited: buffering is a
    // synchronous in-memory push (see bufferViewerTouch), there is nothing here to await.
    batcher.bufferViewerTouch(event.platform, event.source.userId);
  }
  if (seenError) throw seenError;
}

/** Session lifecycle runs regardless of the logging opt-in — streamSessions backs the
 * Analytics/Recap page's session picker (see packages/dashboard/app/(dashboard)/analytics),
 * which is presented as "no new data collection" and isn't gated by the chat/event opt-in. */
async function trackSession(event: StreamEvent, db: Database, redelivered: boolean): Promise<void> {
  if (event.type === 'viewer.count') {
    const viewerCount = Number(event.data.viewerCount ?? event.data.count ?? 0);
    if (Number.isFinite(viewerCount)) {
      await repo.bumpSessionPeakViewers(db, event.platform, viewerCount);
    }
    return;
  }
  if (event.type !== 'stream.online' && event.type !== 'stream.offline') return;
  if (isOvertaken(`session:${event.platform}`, event, redelivered)) return;
  if (event.type === 'stream.online') await handleStreamOnline(db, event.platform);
  else await handleStreamOffline(db, event.platform);
}

/** Chat and event log rows. Nothing after `begin` can fail: buffering is a push in memory. */
async function logRows(event: StreamEvent, db: Database, begin: () => void): Promise<void> {
  const settings = await repo.getLoggingSettings(db);
  if (
    settings.chatLoggingEnabled &&
    (event.type === 'chat.message' || event.type === 'chat.command')
  ) {
    const sessionId = await resolveOpenSessionId(db, event.platform);
    const content =
      typeof event.data.text === 'string'
        ? event.data.text
        : typeof event.data.message === 'string'
          ? event.data.message
          : typeof event.data.rawText === 'string'
            ? event.data.rawText
            : '';
    begin();
    // H3 in the engineering review: buffered and flushed in bulk by write-batcher.ts instead
    // of one INSERT per message — see that module's own doc comment for the full rationale
    // (raid-burst write amplification). Not awaited: buffering is a synchronous in-memory push.
    batcher.bufferChatMessage({
      platform: event.platform,
      sessionId,
      userId: event.source.userId,
      username: event.source.username,
      displayName: event.source.displayName || null,
      content,
    });
  }

  if (settings.eventLoggingEnabled && isLoggableEvent(event.type)) {
    begin();
    batcher.bufferEventLog({
      platform: event.platform,
      type: event.type,
      sourceUserId: event.source.userId || null,
      sourceUsername: event.source.username || null,
      data: event.data,
    });
  }
}

/** Writes an inbound StreamEvent to chat_messages and/or events per the opt-in settings, and
 * maintains stream_sessions lifecycle (open on stream.online, close on stream.offline, track
 * peak viewers on viewer.count). Never throws: `parts` decides what happens to a failure; without
 * it, it is logged. */
export async function logInboundEvent(
  event: StreamEvent,
  db: Database,
  parts: EventParts = directParts((part, err) =>
    log.error(`failed to log inbound event (${part})`, { eventId: event.id, error: err }),
  ),
): Promise<void> {
  await parts.safe('presence', () => trackViewerPresence(event, db));
  await parts.safe('session', () => trackSession(event, db, parts.redelivered));
  await parts.once('log', (begin) => logRows(event, db, begin));
}

/** Test-only escape hatch — the module-level cache would otherwise leak session ids from one
 * test's fake platform names into the next test's assertions. */
export function _resetSessionCacheForTests(): void {
  openSessionIdByPlatform.clear();
  newestHandled.clear();
}
