/**
 * One address for everything: the dashboard passes the overlays' and the viewers' pages on to the
 * services behind it, WebSockets included, so that those need no host name or port of their own.
 */

/** Everything under /overlays/ and /now-playing/; the pages without anything after them are the
 * dashboard's own. */
const OVERLAYS =
  /^\/(?:overlays|now-playing)\/.|^\/(?:streamtool\.js|emotes\.js|games\.(?:js|css)|chat-extras\.(?:js|css))$/;
const VIEWERS =
  /^\/(?:effects|guest|auth\/twitch|auth\/logout|me|leaderboard|store|songqueue|chat-commands)(?:\/|$)/;

/** Set on what is passed on. The overlays ask it for the token, as they do behind any proxy. */
export const OUTSIDE_HEADER = 'x-croft-outside';

/** Where a request goes, or null when it is the dashboard's own. */
export function passOnTo(url: { pathname: string; search: string }): URL | null {
  const { pathname, search } = url;
  // The Croft Heart app. The integrations service checks its key.
  if (pathname === '/api/heart-rate') {
    return new URL(
      '/integrations/heartrate/webhook',
      process.env.INTEGRATIONS_URL ?? 'http://integrations:4004',
    );
  }
  const service = OVERLAYS.test(pathname)
    ? (process.env.OVERLAYS_URL ?? 'http://overlays:4007')
    : VIEWERS.test(pathname)
      ? process.env.PUBLIC_API_URL // unset: this install has no viewer pages here
      : undefined;
  return service ? new URL(pathname + search, service) : null;
}
