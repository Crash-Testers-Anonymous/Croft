import type { Platform } from '@streamtool/shared';

/** Maps a StreamEvent's platform to the Redis command target (connector service) that owns it. */
export const CONNECTOR_BY_PLATFORM: Partial<Record<Platform, string>> = {
  twitch: 'twitch',
  youtube: 'youtube',
  tiktok: 'tiktok',
  discord: 'integrations',
};
