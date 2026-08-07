/**
 * First-time-chatter tracking — "first" means first chat message **this stream
 * session**, not first-time-ever, shared across every connected platform (a
 * viewer who chats on Twitch and then also on YouTube during the same broadcast
 * is not "first-time" twice).
 *
 * Backed by a Redis Set, NOT a plain in-process Set — this has to be computed at `publishEvent`
 * time (packages/shared/src/redis-bus.ts), the one true choke point every StreamEvent passes
 * through before any consumer sees it, because `twitch`, `youtube`, and `tiktok` are three
 * SEPARATE service processes each calling `publishEvent` independently. An in-memory Set living
 * in any one of those processes (or in core, which doesn't call publishEvent at all — it only
 * *reads* the stream after every connector's already written to it) would only ever see that one
 * process's own traffic, not the cross-platform picture this feature needs. Found live: an
 * earlier version of this feature computed the flag inside core's own event-consumer handler and
 * mutated the in-memory StreamEvent object there — which "worked" for core's own trigger
 * matching, but did nothing for overlays/ai/tts, since each of THEM reads the raw stream via its
 * own independent consumer group (see redis-bus.ts's consumeEventsGroup) and never sees whatever
 * core mutated after the fact. The flag has to be baked into the event's `data` before it's
 * XADDed, not after.
 *
 * A Redis Set (not Postgres) keeps this cheap on what is a genuine hot path — every single chat
 * message, not just the "first" ones — while still being safely shared across all three
 * connector processes and reset from a single place (core, on stream.online) without any of them
 * needing to coordinate directly with each other.
 */
import type { Redis } from 'ioredis';

const SEEN_CHATTERS_KEY = 'streamtool:seen-chatters';

/** Floor TTL applied to the seen-chatters set on every write, so a missed `stream.online` reset
 * (connector restart mid-stream, joining an already-live broadcast) self-heals instead of growing
 * this key forever. `stream.online` still resets it immediately in the normal case — this is only
 * the fallback for when that event never arrives. 12h comfortably outlasts any single broadcast. */
const SEEN_CHATTERS_TTL_SECONDS = 12 * 60 * 60;

/**
 * Returns true the FIRST time this is called for a given (platform, userId) pair since the last
 * resetFirstTimeChatters() call; false on every subsequent call for that same pair. Call exactly
 * once per inbound chat.message/chat.command event, before XADDing it — calling it more than
 * once per event would incorrectly mark the second call's answer as "not first" for what should
 * still count as the same, singular first message.
 *
 * `SADD` returns the count of members actually added (0 or 1 for a single member) — exactly the
 * "was this newly added" signal needed here, in one round trip, no separate existence check.
 */
export async function markChatterSeen(
  redis: Redis,
  platform: string,
  userId: string,
): Promise<boolean> {
  const added = await redis.sadd(SEEN_CHATTERS_KEY, `${platform}:${userId}`);
  await redis.expire(SEEN_CHATTERS_KEY, SEEN_CHATTERS_TTL_SECONDS);
  return added === 1;
}

/** Clears the seen-this-session set — call on stream.online (any platform; see
 * packages/core/src/index.ts's onInboundEvent for where this is wired in, same single-consumer
 * side-effect pattern as that function's existing current_game variable update). */
export async function resetFirstTimeChatters(redis: Redis): Promise<void> {
  await redis.del(SEEN_CHATTERS_KEY);
}
