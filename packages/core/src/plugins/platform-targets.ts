import type { Platform } from '@streamtool/shared';

/** Maps a StreamEvent's platform to the Redis command target (connector service) that owns it. */
export const CONNECTOR_BY_PLATFORM: Partial<Record<Platform, string>> = {
  twitch: 'twitch',
  youtube: 'youtube',
  tiktok: 'tiktok',
  kick: 'kick',
  discord: 'integrations',
};

/** The connector for moderation and stream-info commands. Kick's can only send chat, so there is
 * none: callers must say so instead of sending it a command it would drop. */
export const moderationConnector = (platform: Platform): string | undefined =>
  platform === 'kick' ? undefined : CONNECTOR_BY_PLATFORM[platform];
