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
  // STREAM-23 groundwork: asked for up front so the streamer reconnects once. Names checked
  // against dev.twitch.tv/docs/authentication/scopes.
  'channel:read:ads',
  'channel:manage:raids',
  'channel:manage:vips',
  'moderator:manage:shield_mode',
  'moderator:manage:chat_settings',
  'moderator:manage:announcements',
  'user:read:follows',
  'bits:read',
  'channel:read:subscriptions',
  'channel:read:goals',
  'channel:read:hype_train',
  // Tells when a ban is lifted (game effects let that viewer in again).
  'channel:moderate',
  // STREAM-32: watch time, from Get Chatters.
  'moderator:read:chatters',
  // Tells whether a separate bot account is a moderator; without it the bot may not moderate.
  'moderation:read',
];

/** What a missing scope keeps switched off, in the words the Platforms page shows. */
const TWITCH_SCOPE_FEATURES: Record<string, string> = {
  'chat:read': 'reading chat',
  'chat:edit': 'sending chat messages',
  'channel:manage:broadcast': 'stream title, category and markers',
  'channel:manage:predictions': 'predictions',
  'channel:manage:polls': 'polls',
  'channel:manage:redemptions': 'channel point refunds',
  'channel:read:redemptions': 'channel point rewards',
  'clips:edit': 'clips',
  'moderator:manage:banned_users': 'timeouts and bans',
  'moderator:manage:chat_messages': 'deleting chat messages',
  'moderator:manage:shoutouts': 'shoutouts',
  'moderator:read:followers': 'follows',
  'user:read:email': 'account e-mail',
  'channel:read:ads': 'ads',
  'channel:manage:raids': 'raids',
  'channel:manage:vips': 'VIPs',
  'moderator:manage:shield_mode': 'shield mode',
  'moderator:manage:chat_settings': 'followers-only/slow/emote-only chat',
  'moderator:manage:announcements': 'announcements',
  'user:read:follows': 'followed channels',
  'bits:read': 'bits',
  'channel:read:subscriptions': 'subscriptions',
  'channel:read:goals': 'channel goals',
  'channel:read:hype_train': 'hype train',
  'channel:moderate': 'lifted bans',
  'moderator:read:chatters': 'watch time and watch points',
  'moderation:read': 'moderation by a separate bot account',
};

export type TwitchScopeRole = 'streamer' | 'bot';

/** Whose token a scope has to be on: moderator:* calls run as the bot when one is connected. */
export function twitchScopeRole(scope: string, hasBot: boolean): TwitchScopeRole {
  return hasBot && (scope.startsWith('moderator:') || scope.startsWith('chat:'))
    ? 'bot'
    : 'streamer';
}

/** Feature names to show for one account. `granted` null = not read yet, so nothing is claimed. */
export function missingTwitchFeatures(
  granted: readonly string[] | null | undefined,
  role: TwitchScopeRole,
  hasBot: boolean,
): string[] {
  if (!granted) return [];
  const missing = TWITCH_SCOPES.filter(
    (s) => twitchScopeRole(s, hasBot) === role && !granted.includes(s),
  );
  return [...new Set(missing.map((s) => TWITCH_SCOPE_FEATURES[s] ?? s))];
}

/** What a guest streamer signs in with (game effects): read their subs and channel point
 * redemptions, nothing else. Their bits are read from public chat. */
export const TWITCH_GUEST_SCOPES = ['channel:read:redemptions', 'channel:read:subscriptions'];
