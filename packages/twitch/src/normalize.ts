/**
 * Maps raw Twitch EventSub notification payloads (and IRC chat lines, see
 * chat.ts) onto the shared StreamEvent schema. One function per EventSub
 * subscription type — see Vikunja Phase 3 for the full inbound event list.
 */
import type { StreamEvent, StreamEventSource } from '@streamtool/shared';

type Draft = Omit<StreamEvent, 'id' | 'timestamp'>;

// biome-ignore lint/suspicious/noExplicitAny: raw Twitch EventSub payloads, shape varies per subscription type
type TwitchEvent = Record<string, any>;

function userSource(event: TwitchEvent, prefix = 'user'): StreamEventSource {
  return {
    userId: event[`${prefix}_id`] ?? '',
    username: event[`${prefix}_login`] ?? '',
    displayName: event[`${prefix}_name`] ?? event[`${prefix}_login`] ?? '',
  };
}

function broadcasterSource(event: TwitchEvent): StreamEventSource {
  return userSource(event, 'broadcaster_user');
}

const HANDLERS: Record<string, (event: TwitchEvent, raw: unknown) => Draft | null> = {
  'channel.follow': (event, raw) => ({
    platform: 'twitch',
    type: 'follow',
    source: userSource(event),
    data: { followedAt: event.followed_at },
    raw,
  }),
  'channel.subscribe': (event, raw) => ({
    platform: 'twitch',
    type: 'subscribe',
    source: userSource(event),
    data: { tier: event.tier, isGift: event.is_gift },
    raw,
  }),
  'channel.subscription.gift': (event, raw) => ({
    platform: 'twitch',
    type: 'subscribe.gift',
    source: userSource(event),
    data: {
      total: event.total,
      tier: event.tier,
      cumulativeTotal: event.cumulative_total,
      isAnonymous: event.is_anonymous,
    },
    raw,
  }),
  'channel.subscription.message': (event, raw) => ({
    platform: 'twitch',
    type: 'subscribe.milestone',
    source: userSource(event),
    data: {
      tier: event.tier,
      message: event.message?.text,
      cumulativeMonths: event.cumulative_months,
      streakMonths: event.streak_months,
      durationMonths: event.duration_months,
    },
    raw,
  }),
  'channel.cheer': (event, raw) => ({
    platform: 'twitch',
    type: 'cheer',
    source: event.is_anonymous
      ? { userId: '', username: 'anonymous', displayName: 'Anonymous' }
      : userSource(event),
    data: { bits: event.bits, message: event.message, isAnonymous: event.is_anonymous },
    raw,
  }),
  'channel.raid': (event, raw) => ({
    platform: 'twitch',
    type: 'raid',
    source: userSource(event, 'from_broadcaster_user'),
    data: { viewers: event.viewers },
    raw,
  }),
  'channel.channel_points_custom_reward_redemption.add': (event, raw) => ({
    platform: 'twitch',
    type: 'redeem',
    source: userSource(event),
    data: {
      redemptionId: event.id,
      rewardId: event.reward?.id,
      rewardTitle: event.reward?.title,
      cost: event.reward?.cost,
      userInput: event.user_input,
      status: event.status,
      redeemedAt: event.redeemed_at,
    },
    raw,
  }),
  'stream.online': (event, raw) => ({
    platform: 'twitch',
    type: 'stream.online',
    source: broadcasterSource(event),
    data: { streamId: event.id, streamType: event.type, startedAt: event.started_at },
    raw,
  }),
  'stream.offline': (event, raw) => ({
    platform: 'twitch',
    type: 'stream.offline',
    source: broadcasterSource(event),
    data: {},
    raw,
  }),
  'channel.ban': (event, raw) => ({
    platform: 'twitch',
    type: event.is_permanent ? 'ban' : 'timeout',
    source: userSource(event),
    data: {
      moderatorId: event.moderator_user_id,
      moderatorUsername: event.moderator_user_login,
      reason: event.reason,
      bannedAt: event.banned_at,
      endsAt: event.ends_at,
      isPermanent: event.is_permanent,
    },
    raw,
  }),
  'channel.prediction.begin': (event, raw) => predictionEvent('prediction.begin', event, raw),
  'channel.prediction.progress': (event, raw) =>
    predictionEvent('prediction.progress', event, raw),
  'channel.prediction.lock': (event, raw) => predictionEvent('prediction.lock', event, raw),
  'channel.prediction.end': (event, raw) => predictionEvent('prediction.end', event, raw),
  'channel.poll.begin': (event, raw) => pollEvent('poll.begin', event, raw),
  'channel.poll.progress': (event, raw) => pollEvent('poll.progress', event, raw),
  'channel.poll.end': (event, raw) => pollEvent('poll.end', event, raw),
  'channel.hype_train.begin': (event, raw) => hypeTrainEvent('hypetrain.begin', event, raw),
  'channel.hype_train.progress': (event, raw) => hypeTrainEvent('hypetrain.progress', event, raw),
  'channel.hype_train.end': (event, raw) => hypeTrainEvent('hypetrain.end', event, raw),
};

function predictionEvent(type: Draft['type'], event: TwitchEvent, raw: unknown): Draft {
  return {
    platform: 'twitch',
    type,
    source: broadcasterSource(event),
    data: {
      predictionId: event.id,
      title: event.title,
      outcomes: event.outcomes,
      winningOutcomeId: event.winning_outcome_id,
      status: event.status,
      startedAt: event.started_at,
      locksAt: event.locks_at,
    },
    raw,
  };
}

function pollEvent(type: Draft['type'], event: TwitchEvent, raw: unknown): Draft {
  return {
    platform: 'twitch',
    type,
    source: broadcasterSource(event),
    data: {
      pollId: event.id,
      title: event.title,
      choices: event.choices,
      status: event.status,
      startedAt: event.started_at,
      endsAt: event.ends_at,
    },
    raw,
  };
}

function hypeTrainEvent(type: Draft['type'], event: TwitchEvent, raw: unknown): Draft {
  return {
    platform: 'twitch',
    type,
    source: broadcasterSource(event),
    data: {
      hypeTrainId: event.id,
      total: event.total,
      progress: event.progress,
      goal: event.goal,
      level: event.level,
      topContributions: event.top_contributions,
      lastContribution: event.last_contribution,
      startedAt: event.started_at,
      expiresAt: event.expires_at,
      cooldownEndsAt: event.cooldown_ends_at,
    },
    raw,
  };
}

/** cooldown_ends_at on hype_train.end has no dedicated EventSub subscription — synthesized locally. */
export function hypeTrainCooldownEvent(event: TwitchEvent, raw: unknown): Draft {
  return {
    platform: 'twitch',
    type: 'hypetrain.cooldown',
    source: broadcasterSource(event),
    data: { hypeTrainId: event.id, cooldownEndsAt: event.cooldown_ends_at },
    raw,
  };
}

export function normalizeEventSubNotification(
  subscriptionType: string,
  event: TwitchEvent,
  raw: unknown,
): Draft[] {
  const handler = HANDLERS[subscriptionType];
  if (!handler) return [];
  const primary = handler(event, raw);
  if (!primary) return [];
  if (subscriptionType === 'channel.hype_train.end' && event.cooldown_ends_at) {
    return [primary, hypeTrainCooldownEvent(event, raw)];
  }
  return [primary];
}
