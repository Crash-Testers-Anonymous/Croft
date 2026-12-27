/**
 * Maps Twurple's typed EventSub event objects onto the shared StreamEvent
 * schema. One function per subscription type — see Vikunja Phase 3 for the
 * full inbound event list. Each function takes the typed Twurple event
 * object directly (see eventsub.ts's listener wiring).
 */
import type { StreamEvent, StreamEventSource } from '@streamtool/shared';
import type {
  EventSubChannelAdBreakBeginEvent,
  EventSubChannelBanEvent,
  EventSubChannelCheerEvent,
  EventSubChannelFollowEvent,
  EventSubChannelHypeTrainBeginEvent,
  EventSubChannelHypeTrainEndEvent,
  EventSubChannelHypeTrainProgressEvent,
  EventSubChannelPollBeginEvent,
  EventSubChannelPollEndEvent,
  EventSubChannelPollProgressEvent,
  EventSubChannelPredictionBeginEvent,
  EventSubChannelPredictionEndEvent,
  EventSubChannelPredictionLockEvent,
  EventSubChannelPredictionProgressEvent,
  EventSubChannelRaidEvent,
  EventSubChannelRedemptionAddEvent,
  EventSubChannelSubscriptionEvent,
  EventSubChannelSubscriptionGiftEvent,
  EventSubChannelSubscriptionMessageEvent,
  EventSubChannelUnbanEvent,
  EventSubChannelUpdateEvent,
  EventSubChannelVipEvent,
  EventSubStreamOfflineEvent,
  EventSubStreamOnlineEvent,
} from '@twurple/eventsub-base';

type Draft = Omit<StreamEvent, 'id' | 'timestamp'>;

function broadcasterSource(event: {
  broadcasterId: string;
  broadcasterName: string;
  broadcasterDisplayName: string;
}): StreamEventSource {
  return {
    userId: event.broadcasterId,
    username: event.broadcasterName,
    displayName: event.broadcasterDisplayName,
  };
}

export function follow(event: EventSubChannelFollowEvent): Draft {
  return {
    platform: 'twitch',
    type: 'follow',
    source: { userId: event.userId, username: event.userName, displayName: event.userDisplayName },
    data: { followedAt: event.followDate.toISOString() },
    raw: event,
  };
}

export function subscribe(event: EventSubChannelSubscriptionEvent): Draft {
  return {
    platform: 'twitch',
    type: 'subscribe',
    source: { userId: event.userId, username: event.userName, displayName: event.userDisplayName },
    data: { tier: event.tier, isGift: event.isGift },
    raw: event,
  };
}

export function subscribeGift(event: EventSubChannelSubscriptionGiftEvent): Draft {
  return {
    platform: 'twitch',
    type: 'subscribe.gift',
    source: event.isAnonymous
      ? { userId: '', username: 'anonymous', displayName: 'Anonymous' }
      : {
          userId: event.gifterId ?? '',
          username: event.gifterName ?? 'anonymous',
          displayName: event.gifterDisplayName ?? 'Anonymous',
        },
    data: {
      total: event.amount,
      tier: event.tier,
      cumulativeTotal: event.cumulativeAmount,
      isAnonymous: event.isAnonymous,
    },
    raw: event,
  };
}

export function subscribeMilestone(event: EventSubChannelSubscriptionMessageEvent): Draft {
  return {
    platform: 'twitch',
    type: 'subscribe.milestone',
    source: { userId: event.userId, username: event.userName, displayName: event.userDisplayName },
    data: {
      tier: event.tier,
      message: event.messageText,
      cumulativeMonths: event.cumulativeMonths,
      streakMonths: event.streakMonths,
      durationMonths: event.durationMonths,
    },
    raw: event,
  };
}

export function cheer(event: EventSubChannelCheerEvent): Draft {
  return {
    platform: 'twitch',
    type: 'cheer',
    source: event.isAnonymous
      ? { userId: '', username: 'anonymous', displayName: 'Anonymous' }
      : {
          userId: event.userId ?? '',
          username: event.userName ?? 'anonymous',
          displayName: event.userDisplayName ?? 'Anonymous',
        },
    data: { bits: event.bits, message: event.message, isAnonymous: event.isAnonymous },
    raw: event,
  };
}

export function raid(event: EventSubChannelRaidEvent): Draft {
  return {
    platform: 'twitch',
    type: 'raid',
    source: {
      userId: event.raidingBroadcasterId,
      username: event.raidingBroadcasterName,
      displayName: event.raidingBroadcasterDisplayName,
    },
    data: { viewers: event.viewers },
    raw: event,
  };
}

export function adBegin(event: EventSubChannelAdBreakBeginEvent): Draft {
  return {
    platform: 'twitch',
    type: 'ad.begin',
    source: {
      userId: event.broadcasterId,
      username: event.broadcasterName,
      displayName: event.broadcasterDisplayName,
    },
    data: {
      durationSeconds: event.durationSeconds,
      startedAt: event.startDate.toISOString(),
      isAutomatic: event.isAutomatic,
    },
    raw: event,
  };
}

export function vipRemove(event: EventSubChannelVipEvent): Draft {
  return {
    platform: 'twitch',
    type: 'vip.remove',
    source: { userId: event.userId, username: event.userName, displayName: event.userDisplayName },
    data: {},
    raw: event,
  };
}

export function redemptionAdd(event: EventSubChannelRedemptionAddEvent): Draft {
  return {
    platform: 'twitch',
    type: 'redeem',
    source: { userId: event.userId, username: event.userName, displayName: event.userDisplayName },
    data: {
      redemptionId: event.id,
      rewardId: event.rewardId,
      rewardTitle: event.rewardTitle,
      cost: event.rewardCost,
      userInput: event.input,
      status: event.status,
      redeemedAt: event.redemptionDate.toISOString(),
    },
    raw: event,
  };
}

export function streamOnline(event: EventSubStreamOnlineEvent): Draft {
  return {
    platform: 'twitch',
    type: 'stream.online',
    source: broadcasterSource(event),
    data: { streamId: event.id, streamType: event.type, startedAt: event.startDate.toISOString() },
    raw: event,
  };
}

export function streamOffline(event: EventSubStreamOfflineEvent): Draft {
  return {
    platform: 'twitch',
    type: 'stream.offline',
    source: broadcasterSource(event),
    data: {},
    raw: event,
  };
}

/** Fires on any channel metadata change (title, language, mature flag, ...), not just a category
 * switch — core only acts on categoryName (see index.ts's onInboundEvent), so a title-only edit
 * is a harmless no-op write of the same current_game value. */
export function channelUpdate(event: EventSubChannelUpdateEvent): Draft {
  return {
    platform: 'twitch',
    type: 'stream.category_change',
    source: broadcasterSource(event),
    data: { categoryId: event.categoryId, categoryName: event.categoryName },
    raw: event,
  };
}

export function ban(event: EventSubChannelBanEvent): Draft {
  return {
    platform: 'twitch',
    type: event.isPermanent ? 'ban' : 'timeout',
    source: { userId: event.userId, username: event.userName, displayName: event.userDisplayName },
    data: {
      moderatorId: event.moderatorId,
      moderatorUsername: event.moderatorName,
      reason: event.reason,
      bannedAt: event.startDate.toISOString(),
      endsAt: event.endDate?.toISOString(),
      isPermanent: event.isPermanent,
    },
    raw: event,
  };
}

export function unban(event: EventSubChannelUnbanEvent): Draft {
  return {
    platform: 'twitch',
    type: 'unban',
    source: { userId: event.userId, username: event.userName, displayName: event.userDisplayName },
    data: { moderatorId: event.moderatorId, moderatorUsername: event.moderatorName },
    raw: event,
  };
}

type PredictionEvent =
  | EventSubChannelPredictionBeginEvent
  | EventSubChannelPredictionProgressEvent
  | EventSubChannelPredictionLockEvent
  | EventSubChannelPredictionEndEvent;

export function prediction(type: Draft['type'], event: PredictionEvent): Draft {
  return {
    platform: 'twitch',
    type,
    source: broadcasterSource(event),
    data: {
      predictionId: event.id,
      title: event.title,
      outcomes: event.outcomes,
      winningOutcomeId: 'winningOutcomeId' in event ? event.winningOutcomeId : undefined,
      status: 'status' in event ? event.status : undefined,
      startedAt: event.startDate.toISOString(),
    },
    raw: event,
  };
}

type PollEvent =
  | EventSubChannelPollBeginEvent
  | EventSubChannelPollProgressEvent
  | EventSubChannelPollEndEvent;

export function poll(type: Draft['type'], event: PollEvent): Draft {
  return {
    platform: 'twitch',
    type,
    source: broadcasterSource(event),
    data: {
      pollId: event.id,
      title: event.title,
      choices: event.choices,
      status: 'status' in event ? event.status : undefined,
      startedAt: event.startDate.toISOString(),
      endsAt: event.endDate.toISOString(),
    },
    raw: event,
  };
}

type HypeTrainEvent =
  | EventSubChannelHypeTrainBeginEvent
  | EventSubChannelHypeTrainProgressEvent
  | EventSubChannelHypeTrainEndEvent;

export function hypeTrain(type: Draft['type'], event: HypeTrainEvent): Draft {
  return {
    platform: 'twitch',
    type,
    source: broadcasterSource(event),
    data: {
      hypeTrainId: event.id,
      total: event.total,
      level: event.level,
      topContributors: event.topContributors,
      startedAt: event.startDate.toISOString(),
      ...('progress' in event ? { progress: event.progress, goal: event.goal } : {}),
      ...('expiryDate' in event ? { expiresAt: event.expiryDate.toISOString() } : {}),
      ...('cooldownEndDate' in event
        ? { cooldownEndsAt: event.cooldownEndDate.toISOString() }
        : {}),
    },
    raw: event,
  };
}

/** cooldown_ends_at on hype train end has no dedicated EventSub subscription — synthesized locally. */
export function hypeTrainCooldown(event: EventSubChannelHypeTrainEndEvent): Draft {
  return {
    platform: 'twitch',
    type: 'hypetrain.cooldown',
    source: broadcasterSource(event),
    data: { hypeTrainId: event.id, cooldownEndsAt: event.cooldownEndDate.toISOString() },
    raw: event,
  };
}
