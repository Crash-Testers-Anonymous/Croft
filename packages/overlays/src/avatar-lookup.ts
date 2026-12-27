/** Twitch chat carries no profile picture; the twitch service looks it up once per viewer. */
const TWITCH_URL = process.env.TWITCH_URL ?? 'http://twitch:4001';
const SERVICE_TOKEN = process.env.SERVICE_TOKEN;
const MAX_CACHED = 1000;

const cache = new Map<string, string | null>();

export async function twitchAvatarUrl(userId: string): Promise<string | null> {
  if (!/^\d{1,20}$/.test(userId)) return null;
  const cached = cache.get(userId);
  if (cached !== undefined) return cached;
  try {
    const res = await fetch(`${TWITCH_URL}/users/${userId}/avatar`, {
      headers: SERVICE_TOKEN ? { authorization: `Bearer ${SERVICE_TOKEN}` } : {},
      signal: AbortSignal.timeout(5_000),
    });
    if (!res.ok) return null;
    const { url } = (await res.json()) as { url?: unknown };
    const picture = typeof url === 'string' && url.startsWith('https://') ? url : null;
    cache.set(userId, picture);
    // Oldest first out, so an 8-hour stream cannot grow this without bound.
    if (cache.size > MAX_CACHED) cache.delete(cache.keys().next().value as string);
    return picture;
  } catch {
    return null;
  }
}
