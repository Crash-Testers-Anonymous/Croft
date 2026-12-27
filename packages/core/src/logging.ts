/**
 * Chat/event log write path — the "wire it up" half of DB6 (chatMessages
 * and events tables were modeled but never written to; see schema.ts's
 * comments above each). One entry point, logInboundEvent, called from every
 * inbound StreamEvent in index.ts's subscribeToEvents handler, same as
 * handleInboundEvent's action-trigger matching.
 *
 * Both writers are opt-in, gated by repo.ts's getLoggingSettings (backed by
 * the Dashboard's Settings page — see chatLoggingEnabled/eventLoggingEnabled
 * in the `integrations` row named 'dashboard-settings'). Logging failures
 * are caught and logged, never thrown — a logging bug should not be able to
 * take down action-trigger processing, which runs in the same event loop.
 */
import type { Database } from '@streamtool/db';
import { createLogger, type StreamEvent } from '@streamtool/shared';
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

/** Active-viewer presence for watch-time loyalty accrual (see scheduler.ts's startWatchTimeLoop)
 * — kept in its own try/catch, separate from logInboundEvent's, so a presence-tracking hiccup
 * can't also take down chat/event logging for the same event (and vice-versa). */
async function trackViewerPresence(event: StreamEvent, db: Database): Promise<void> {
  // Its own catch: a failure here must not stop the presence bookkeeping below.
  const isBot = await trackSeenViewer(db, event).catch((err) => {
    log.error('failed to record a seen viewer', { eventId: event.id, error: err });
    return false;
  });
  if (isBot) return;
  try {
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
  } catch (err) {
    log.error('failed to track viewer presence', { eventId: event.id, error: err });
  }
}

/** Writes an inbound StreamEvent to chat_messages and/or events per the opt-in settings, and
 * maintains stream_sessions lifecycle (open on stream.online, close on stream.offline, track
 * peak viewers on viewer.count). Never throws — logging failures are caught and reported. */
export async function logInboundEvent(event: StreamEvent, db: Database): Promise<void> {
  await trackViewerPresence(event, db);
  try {
    // Session lifecycle runs regardless of the logging opt-in — streamSessions backs the
    // Analytics/Recap page's session picker (see packages/dashboard/app/(dashboard)/analytics),
    // which is presented as "no new data collection" and isn't gated by the chat/event opt-in.
    if (event.type === 'stream.online') {
      await handleStreamOnline(db, event.platform);
    } else if (event.type === 'stream.offline') {
      await handleStreamOffline(db, event.platform);
    } else if (event.type === 'viewer.count') {
      const viewerCount = Number(event.data.viewerCount ?? event.data.count ?? 0);
      if (Number.isFinite(viewerCount)) {
        await repo.bumpSessionPeakViewers(db, event.platform, viewerCount);
      }
    }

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
      batcher.bufferEventLog({
        platform: event.platform,
        type: event.type,
        sourceUserId: event.source.userId || null,
        sourceUsername: event.source.username || null,
        data: event.data,
      });
    }
  } catch (err) {
    log.error('failed to log inbound event', { eventId: event.id, error: err });
  }
}

/** Test-only escape hatch — the module-level cache would otherwise leak session ids from one
 * test's fake platform names into the next test's assertions. */
export function _resetSessionCacheForTests(): void {
  openSessionIdByPlatform.clear();
}
