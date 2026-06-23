/**
 * The one Twitch OAuth scope list requested when a streamer connects their
 * account (packages/dashboard/lib/platforms/connect.ts) — and the same list
 * the twitch service must claim its stored token already has
 * (packages/twitch/src/auth.ts's toAccessToken()) so @twurple/auth's
 * RefreshingAuthProvider trusts the token for chat/EventSub instead of
 * treating it as scope-less and refusing to use it. These two call sites
 * MUST stay in sync — a mismatch means either an authorize URL that doesn't
 * request what the bot needs, or a live token that has the right scopes but
 * gets rejected locally because the service doesn't know it does.
 */
export const TWITCH_SCOPES = [
  'chat:read',
  'chat:edit',
  'channel:manage:broadcast',
  'channel:manage:predictions',
  'channel:manage:polls',
  'channel:manage:redemptions',
  'channel:read:redemptions',
  'clips:edit',
  'moderator:manage:banned_users',
  'moderator:manage:chat_messages',
  'moderator:manage:shoutouts',
  'moderator:read:followers',
  'user:read:email',
];
