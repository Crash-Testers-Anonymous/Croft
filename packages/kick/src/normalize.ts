/**
 * Maps Kick's webhook event payloads onto the shared StreamEvent schema — one function per event
 * type, matching packages/twitch/src/normalize.ts's convention. Ported from the payload shapes
 * originally sketched in packages/integrations/src/integrations/kick.ts (now removed — this
 * service replaces it) rather than rewritten from scratch.
 *
 * UNVERIFIED AGAINST A LIVE KICK ACCOUNT — same caveat as api.ts/auth.ts: the field names below
 * (sender/user object shape, message content field, gift-sub count field, etc.) are Kick's
 * documented shapes as best understood, not a confirmed capture of a real payload. Parsing is
 * deliberately defensive/tolerant of a couple of plausible variants (same approach tits.ts takes)
 * rather than assuming one exact schema.
 */
import type { StreamEvent, StreamEventSource } from '@streamtool/shared';
import { syntheticUserId } from './identity.js';

type Draft = Omit<StreamEvent, 'id' | 'timestamp'>;

export interface KickUser {
  id?: number | string;
  username?: string;
  displayName?: string;
  display_name?: string;
  profile_picture?: string;
  avatar?: string;
}

export interface KickChatMessagePayload {
  sender?: KickUser;
  user?: KickUser;
  content?: string;
  message?: string;
  message_id?: string;
}

export interface KickFollowPayload {
  follower?: KickUser;
  user?: KickUser;
}

export interface KickSubscriptionPayload {
  subscriber?: KickUser;
  user?: KickUser;
  months?: number;
  duration?: number;
  gifter?: KickUser;
  gifted_usernames?: string[];
  giftees?: KickUser[];
}

function pickString(...candidates: unknown[]): string | undefined {
  for (const c of candidates) {
    if (typeof c === 'string' && c.length > 0) return c;
  }
  return undefined;
}

export function kickUserSource(
  user: KickUser | undefined,
  fallbackName = 'unknown',
): StreamEventSource {
  const displayName =
    pickString(user?.displayName, user?.display_name, user?.username) ?? fallbackName;
  const userId = user?.id !== undefined ? `kick:${user.id}` : syntheticUserId(displayName);
  return {
    userId,
    username: pickString(user?.username, displayName) ?? displayName,
    displayName,
    avatarUrl: pickString(user?.profile_picture, user?.avatar),
  };
}

export function chatMessage(payload: KickChatMessagePayload): Draft | null {
  const text = (pickString(payload.content, payload.message) ?? '').trim();
  if (!text) return null;
  const isCommand = text.startsWith('!');
  const [commandName, ...args] = isCommand ? text.slice(1).split(' ') : [];
  const messageId = pickString(payload.message_id);
  return {
    platform: 'kick',
    type: isCommand ? 'chat.command' : 'chat.message',
    source: kickUserSource(payload.sender ?? payload.user),
    data: {
      ...(isCommand ? { command: commandName, args, rawText: text } : { text }),
      ...(messageId ? { messageId } : {}),
    },
  };
}

export function follow(payload: KickFollowPayload): Draft {
  return {
    platform: 'kick',
    type: 'follow',
    source: kickUserSource(payload.follower ?? payload.user),
    data: {},
  };
}

export function subscribe(payload: KickSubscriptionPayload): Draft {
  const months = payload.months ?? payload.duration;
  return {
    platform: 'kick',
    type: months && months > 1 ? 'subscribe.milestone' : 'subscribe',
    source: kickUserSource(payload.subscriber ?? payload.user),
    data: { months },
  };
}

export function subscribeGift(payload: KickSubscriptionPayload): Draft {
  const gifteeCount = payload.giftees?.length ?? payload.gifted_usernames?.length ?? 1;
  return {
    platform: 'kick',
    type: 'subscribe.gift',
    source: kickUserSource(payload.gifter),
    data: { count: gifteeCount },
  };
}

export interface KickBanPayload {
  moderator?: KickUser & { user_id?: number | string };
  banned_user?: KickUser & { user_id?: number | string };
  metadata?: { reason?: string; created_at?: string; expires_at?: string | null };
}

export function ban(payload: KickBanPayload): Draft {
  const banned = payload.banned_user;
  const { reason, created_at, expires_at } = payload.metadata ?? {};
  const moderator = payload.moderator?.username;
  const seconds = expires_at
    ? Math.round((Date.parse(expires_at) - Date.parse(created_at ?? '')) / 1000)
    : 0;
  return {
    platform: 'kick',
    // An expiry means a timeout; a permanent ban has none.
    type: expires_at ? 'timeout' : 'ban',
    source: kickUserSource(banned && { ...banned, id: banned.user_id ?? banned.id }),
    data: {
      reason,
      ...(seconds > 0 ? { durationSeconds: seconds } : {}),
      ...(moderator ? { moderatorUsername: moderator } : {}),
    },
  };
}

export interface KickLivestreamPayload {
  broadcaster?: KickUser & { user_id?: number | string; channel_slug?: string };
  is_live?: boolean;
  title?: string;
  started_at?: string | null;
  ended_at?: string | null;
}

/** livestream.status.updated: how a Kick-only stream counts as live. */
export function livestreamStatus(payload: KickLivestreamPayload): Draft | null {
  if (typeof payload.is_live !== 'boolean') return null;
  const user = payload.broadcaster;
  const slug = user?.channel_slug;
  return {
    platform: 'kick',
    type: payload.is_live ? 'stream.online' : 'stream.offline',
    source: kickUserSource(user && { ...user, id: user.user_id ?? user.id }),
    data: payload.is_live
      ? {
          title: payload.title,
          startedAt: payload.started_at ?? undefined,
          ...(slug ? { url: `https://kick.com/${encodeURIComponent(slug)}` } : {}),
        }
      : {},
  };
}
