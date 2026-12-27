/**
 * Which StreamEvent types get written to the `events` table (see
 * @streamtool/db's schema.ts — "Event log (subs, raids, donations,
 * predictions, etc.)"). An explicit include-list rather than an
 * exclude-list, same reasoning as overlays' tip-cup.ts FINANCIAL_EVENT_TYPES
 * — a new high-frequency EventType added later (another viewer.*-style tick,
 * another third-party integration's noisy passthrough) is excluded by
 * default instead of silently flooding the event log until someone notices.
 *
 * Deliberately excluded: chat.message/chat.command (logged separately to
 * chat_messages, see logging.ts), viewer.join/leave/count and
 * watchtime.tick (high-frequency presence/accrual churn, not "an event
 * happened"), points.awarded (internal loyalty bookkeeping, already has its
 * own ledger — see repo.ts's loyaltyLedger), heartrate.update (per-second
 * telemetry), and the raw third-party passthroughs (obs.*, vtubestudio.*,
 * osc.message, midi.*, websocket.client.message, http.poll.change) which
 * are wiring events for integrations, not community/stream activity.
 */
import type { EventType } from '@streamtool/shared';

export const LOGGED_EVENT_TYPES: ReadonlySet<EventType> = new Set<EventType>([
  'follow',
  'subscribe',
  'subscribe.gift',
  'subscribe.milestone',
  'cheer',
  'superchat',
  'gift',
  'donation',
  'raid',
  'host',
  'redeem',
  'like',
  'share',
  'ban',
  'timeout',
  'unban',
  'message.delete',
  'moderation.flag',
  'prediction.begin',
  'prediction.progress',
  'prediction.lock',
  'prediction.end',
  'poll.begin',
  'poll.progress',
  'poll.end',
  'hypetrain.begin',
  'hypetrain.progress',
  'hypetrain.end',
  'hypetrain.cooldown',
  'kofi.donation',
]);

export function isLoggableEvent(type: EventType): boolean {
  return LOGGED_EVENT_TYPES.has(type);
}
