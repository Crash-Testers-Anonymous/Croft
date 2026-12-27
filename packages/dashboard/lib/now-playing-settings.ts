/** Turns the Now Playing form into stored settings. Secrets are write-only and encrypted. */
import { encryptSecret } from '@streamtool/shared';

const originOf = (url: string) => {
  try {
    return new URL(url).origin;
  } catch {
    return '';
  }
};

export function nowPlayingFromForm(
  form: FormData,
  existing: Record<string, unknown>,
): Record<string, unknown> {
  const text = (key: string) =>
    String(form.get(key) ?? '')
      .trim()
      .slice(0, 300);
  const old = (key: string) => String(existing[key] ?? '');
  const url = (key: string) => (/^https?:\/\//.test(text(key)) ? text(key) : '');
  const secret = (key: string, keep: boolean) => {
    const typed = text(key);
    if (typed) return encryptSecret(typed);
    return keep ? old(key) : '';
  };
  const navidromeUrl = url('navidromeUrl');
  const spotifyClientId = text('spotifyClientId');
  return {
    apiToken: old('apiToken'),
    spotifyClientId,
    spotifyClientSecret: secret('spotifyClientSecret', Boolean(spotifyClientId)),
    navidromeUrl,
    navidromeUser: text('navidromeUser'),
    // A saved password is only ever sent to the server it was typed for.
    navidromePassword: secret(
      'navidromePassword',
      originOf(navidromeUrl) === originOf(old('navidromeUrl')),
    ),
    listenbrainzUrl: url('listenbrainzUrl'),
    listenbrainzUser: text('listenbrainzUser'),
  };
}
