/**
 * The normalized event every connector/integration publishes to Redis, and
 * every downstream service (core, overlays, tts, ai, public-api) consumes.
 * See docs on Phase 1 in Vikunja for the full rationale.
 */

export type Platform =
  | 'twitch'
  | 'youtube'
  | 'tiktok'
  | 'streamelements'
  | 'pulsoid'
  | 'kofi'
  | 'patreon'
  | 'paypal'
  | 'throne'
  | 'obs'
  | 'vtubestudio'
  | 'osc'
  | 'midi'
  | 'discord'
  | 'websocket-client'
  | 'http-poll'
  | 'internal';

export type EventType =
  // Chat
  | 'chat.message'
  | 'chat.command'
  // Follow / Sub
  | 'follow'
  | 'subscribe'
  | 'subscribe.gift'
  | 'subscribe.milestone'
  // Financial
  | 'cheer'
  | 'superchat'
  | 'gift'
  | 'donation'
  // Raids / Hosts
  | 'raid'
  | 'host'
  // Channel Points
  | 'redeem'
  // Stream state
  | 'stream.online'
  | 'stream.offline'
  | 'stream.category_change'
  | 'viewer.join'
  | 'viewer.leave'
  | 'viewer.count'
  // Social (native TikTok events with no Twitch/YouTube equivalent)
  | 'like'
  | 'share'
  // Moderation (inbound — things that happened)
  | 'ban'
  | 'timeout'
  | 'message.delete'
  // Moderation (outbound-ish — ai's moderation-assist flags a message; a
  // Dashboard-configured action with mod.timeout/mod.ban/mod.delete_message
  // steps is what actually acts on it, see Phase 9)
  | 'moderation.flag'
  // Twitch Predictions / Polls / Hype Train (real EventSub events)
  | 'prediction.begin'
  | 'prediction.progress'
  | 'prediction.lock'
  | 'prediction.end'
  | 'poll.begin'
  | 'poll.progress'
  | 'poll.end'
  | 'hypetrain.begin'
  | 'hypetrain.progress'
  | 'hypetrain.end'
  | 'hypetrain.cooldown'
  // Loyalty (internal)
  | 'points.awarded'
  | 'watchtime.tick'
  // Third-party
  | 'heartrate.update'
  | 'obs.scene.change'
  | 'vtubestudio.model.change'
  | 'vtubestudio.hotkey.trigger'
  | 'osc.message'
  | 'midi.note'
  | 'midi.cc'
  | 'kofi.donation'
  | 'discord.message'
  | 'vtubestudio.tracking.lost'
  | 'vtubestudio.tracking.found'
  // Generic connections (Phase 6) — the streamer-configured "logical" event
  // type lives in `data.eventType` / `data.instanceName` rather than here,
  // since these two cover an open set of third-party services the fixed
  // EventType union can't enumerate in advance.
  | 'websocket.client.message'
  | 'http.poll.change';

export interface StreamEventSource {
  userId: string;
  username: string;
  displayName: string;
  avatarUrl?: string;
}

export interface StreamEvent<TData = Record<string, unknown>> {
  id: string;
  timestamp: string;
  platform: Platform;
  type: EventType;
  source: StreamEventSource;
  data: TData;
  /** Original upstream payload, kept for debugging. Never rely on this in trigger logic. */
  raw?: unknown;
}

export type UserLevel =
  | 'everyone'
  | 'follower'
  | 'subscriber'
  | 'vip'
  | 'moderator'
  | 'broadcaster';

/** Redis pub/sub channel every StreamEvent is published to. Downstream services subscribe here. */
export const STREAM_EVENTS_CHANNEL = 'streamtool:events';

/** Redis Stream every StreamEvent is also XADDed to (dual-write alongside STREAM_EVENTS_CHANNEL's
 * PUBLISH — see docs/redis-streams-migration.md Phase 1). Nothing reads this yet; it exists so the
 * stream-side tooling (XLEN/XRANGE/consumer lag) can be built and validated against real traffic
 * before core's consumption moves over to it in Phase 2. */
export const STREAM_EVENTS_STREAM = 'streamtool:events:stream';

/** Redis pub/sub channel core dispatches outbound commands on. Connector/integration/tts/ai services subscribe and filter by `target`. */
export const COMMANDS_CHANNEL = 'streamtool:commands';

/** Redis pub/sub channel the tts service publishes queue state on after every change — dashboard subscribes for a live "now playing" view. */
export const TTS_QUEUE_CHANNEL = 'streamtool:tts:queue';

export interface OutboundCommand {
  target: string; // 'twitch' | 'youtube' | 'tiktok' | 'integrations' | 'tts' | 'ai' | 'overlays'
  type: string; // e.g. 'chat.send', 'obs.command', 'mod.timeout'
  payload: Record<string, unknown>;
}
