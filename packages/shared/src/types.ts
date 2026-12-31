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
  | 'heartrate'
  | 'kofi'
  | 'patreon'
  | 'paypal'
  | 'throne'
  | 'obs'
  | 'vtubestudio'
  | 'osc'
  | 'midi'
  | 'discord'
  | 'tits'
  | 'websocket-client'
  | 'http-poll'
  | 'donordrive'
  | 'crowdcontrol'
  | 'minecraft'
  | 'kick'
  | 'internal';

export type EventType =
  // Chat
  | 'chat.message'
  | 'chat.command'
  // A viewer's first message this stream session (published by core)
  | 'chat.first_message'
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
  // Twitch ad breaks. begin comes from EventSub; warning and end are published by core.
  | 'ad.warning'
  | 'ad.begin'
  | 'ad.end'
  // Twitch VIP taken away (by anyone) — core uses it to forget a temporary VIP
  | 'vip.remove'
  // Social (native TikTok events with no Twitch/YouTube equivalent)
  | 'like'
  | 'share'
  // Moderation (inbound — things that happened)
  | 'ban'
  | 'timeout'
  | 'unban'
  | 'message.delete'
  // A moderator cleared the whole chat (Twitch CLEARCHAT with no user)
  | 'chat.clear'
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
  | 'http.poll.change'
  | 'crowdcontrol.effect'
  // Something the streamer said (core's voice.ts). Never stored.
  | 'voice.heard';

export interface StreamEventSource {
  userId: string;
  username: string;
  displayName: string;
  avatarUrl?: string;
}

/** Set only on events of a guest streamer's channel (game effects, docs/features/game-effects.md). Those go to
 * GUEST_EVENTS_STREAM, never to STREAM_EVENTS_STREAM: nothing but game effects may react to them. */
export interface StreamEventChannel {
  kind: 'guest';
  /** guest_channels.id */
  guestId: number;
  login: string;
}

export interface StreamEvent<TData = Record<string, unknown>> {
  id: string;
  timestamp: string;
  platform: Platform;
  type: EventType;
  source: StreamEventSource;
  data: TData;
  channel?: StreamEventChannel;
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

/** Redis Stream every StreamEvent is XADDed to. Every consumer (core, overlays, ai, tts's
 * chat-TTS) reads this via its own Streams consumer group — see @streamtool/shared's
 * consumeEventsGroup. Previously dual-written alongside a `streamtool:events` pub/sub channel
 * during the Streams migration (docs/develop/redis-streams.md Phases 1–2); that channel and
 * its readers are gone as of Phase 3 — this stream is the only event transport now. */
export const STREAM_EVENTS_STREAM = 'streamtool:events:stream';

/** Events of guest streamers' channels, read by core's game effects only. */
export const GUEST_EVENTS_STREAM = 'streamtool:guest-events:stream';

/** Redis pub/sub channel core dispatches outbound commands on. Connector/integration/tts/ai services subscribe and filter by `target`. */
export const COMMANDS_CHANNEL = 'streamtool:commands';

/** Redis pub/sub channel the tts service publishes queue state on after every change — dashboard subscribes for a live "now playing" view. */
export const TTS_QUEUE_CHANNEL = 'streamtool:tts:queue';

export interface OutboundCommand {
  target: string; // 'twitch' | 'youtube' | 'tiktok' | 'integrations' | 'tts' | 'ai' | 'overlays'
  type: string; // e.g. 'chat.send', 'obs.command', 'mod.timeout'
  payload: Record<string, unknown>;
}
