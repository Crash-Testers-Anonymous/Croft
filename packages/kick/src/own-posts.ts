/**
 * Kick delivers our own posts back as chat webhooks. Unlike Twitch's chat client, which never
 * echoes them, that would let a reply that matches its own trigger answer itself forever, so the
 * webhook drops a line this service has just posted.
 */
const ECHO_WINDOW_MS = 60_000;
let posts: { userId: string | null; text: string; at: number }[] = [];

export function rememberPost(userId: string | null, text: string, now = Date.now()): void {
  posts = posts.filter((p) => now - p.at < ECHO_WINDOW_MS);
  posts.push({ userId, text: text.trim(), at: now });
}

/** True once per post, for a line with its text from the account that posted it. `userId` is as
 * events carry it ("kick:123"). */
export function isOwnPost(userId: string, text: unknown, now = Date.now()): boolean {
  const index = posts.findIndex(
    (p) =>
      now - p.at < ECHO_WINDOW_MS &&
      p.text === text &&
      (p.userId === null || userId === `kick:${p.userId}`),
  );
  if (index < 0) return false;
  posts.splice(index, 1);
  return true;
}
