/** Twitch, YouTube, TikTok and Kick. */
export const PLATFORM_COUNT = 4;

/** How many of them are connected. TikTok has no sign-in: there the username is enough. */
export const connectedPlatforms = (
  accounts: {
    platform: string;
    role: string;
    connectedAt: Date | null;
    username: string | null;
  }[],
) =>
  accounts.filter(
    (a) => a.role === 'streamer' && (a.platform === 'tiktok' ? a.username : a.connectedAt),
  ).length;
