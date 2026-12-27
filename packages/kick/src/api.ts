/**
 * Thin Kick REST API client. No SDK exists for Kick, so this is a hand-rolled fetch wrapper —
 * see auth.ts's own header comment for the token-refresh strategy (reactive: retry once on 401,
 * not proactive expiry tracking).
 *
 * UNVERIFIED AGAINST A LIVE KICK ACCOUNT — every endpoint path/payload shape below is built from
 * Kick's public API documentation (docs.kick.com) as understood at the time this was written, not
 * a confirmed capture against a real account (this environment has no live Kick Developer app to
 * test against). Each function below flags what specifically is unconfirmed. Treat this the same
 * way the rest of this codebase treats tits.ts/voicemod.ts/the original kick.ts webhook module:
 * a documented best effort, not a verified integration — confirm against a live account before
 * depending on it in production.
 */

import type { Database } from '@streamtool/db';
import { createLogger } from '@streamtool/shared';
import { type KickAccount, refreshAccessToken } from './auth.js';

const log = createLogger('kick');

const API_BASE = 'https://api.kick.com/public/v1';

export class KickApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

/**
 * Issues `path` against Kick's API using `account`'s access token, refreshing once and retrying
 * once on a 401 (see auth.ts's header comment for why this is reactive rather than proactive).
 * Mutates `account.accessToken` in place on a successful refresh, same as auth.ts's
 * refreshAccessToken itself — callers holding the same account reference see the new token.
 */
async function request(
  db: Database,
  account: KickAccount,
  path: string,
  init: RequestInit = {},
): Promise<Response> {
  const doFetch = () =>
    fetch(`${API_BASE}${path}`, {
      ...init,
      headers: {
        authorization: `Bearer ${account.accessToken}`,
        'content-type': 'application/json',
        ...init.headers,
      },
    });

  let res = await doFetch();
  if (res.status === 401) {
    await refreshAccessToken(db, account);
    res = await doFetch();
  }
  return res;
}

/** UNVERIFIED: exact path/payload shape for sending a chat message as the connected account.
 * Modeled on Kick's documented `/public/v1/chat` POST endpoint (message content + an optional
 * broadcaster_user_id to post as a moderator/bot into a channel other than the token owner's
 * own). */
export async function sendChatMessage(
  db: Database,
  account: KickAccount,
  broadcasterUserId: string,
  message: string,
): Promise<void> {
  const res = await request(db, account, '/chat', {
    method: 'POST',
    body: JSON.stringify({
      broadcaster_user_id: Number(broadcasterUserId),
      content: message,
      type: 'user',
    }),
  });
  if (!res.ok) {
    throw new KickApiError(res.status, `kick chat send failed: ${await res.text()}`);
  }
}

/** UNVERIFIED: exact path/payload shape for registering webhook event subscriptions. Modeled on
 * Kick's documented `/public/v1/events/subscriptions` POST endpoint (an array of event `name` +
 * `version`, delivered to whatever webhook URL is registered against the app in the Kick
 * Developer dashboard — unlike Twitch/Discord, Kick does not appear to take a per-subscription
 * callback URL in this call; the receiving URL is configured once at the app level). Called by
 * connector.ts whenever the connected account changes, so a reconnect/token-refresh re-asserts
 * the subscription set rather than assuming a stale one is still active. */
export async function subscribeToWebhookEvents(
  db: Database,
  account: KickAccount,
  eventNames: string[],
): Promise<void> {
  const res = await request(db, account, '/events/subscriptions', {
    method: 'POST',
    body: JSON.stringify({
      events: eventNames.map((name) => ({ name, version: 1 })),
    }),
  });
  if (!res.ok) {
    // Non-fatal: webhook events may already be subscribed from a prior run, or Kick may reject a
    // duplicate subscription request outright — logged, not thrown, so a connector reconnect
    // (e.g. after a token refresh) doesn't hard-fail just because subscriptions already exist.
    log.warn('kick webhook subscription request did not succeed', {
      status: res.status,
      body: await res.text().catch(() => ''),
    });
  }
}

/** UNVERIFIED: exact path/response shape for the current-user identity lookup. Modeled on Kick's
 * documented `/public/v1/users` GET endpoint (returns the token owner's own profile when called
 * with no query params). Used by the Dashboard's OAuth callback (see packages/dashboard/lib/
 * platforms/connect.ts) to resolve externalUserId/username right after the token exchange — kept
 * here too as the same lookup this service would need if it ever has to re-resolve identity
 * itself (e.g. a token refresh that also rotates the user's own session). */
export async function getCurrentUser(
  db: Database,
  account: KickAccount,
): Promise<{ id: string; username: string } | null> {
  const res = await request(db, account, '/users');
  if (!res.ok) return null;
  const body = (await res.json()) as { data?: Array<{ user_id: number; name: string }> };
  const user = body.data?.[0];
  if (!user) return null;
  return { id: String(user.user_id), username: user.name };
}

/** Sets the channel's stream title (docs.kick.com/apis/channels: PATCH /channels, scope
 * channel:write, 204 on success). Not yet tried against a live Kick account. */
export async function updateStreamTitle(
  db: Database,
  account: KickAccount,
  title: string,
): Promise<void> {
  const res = await request(db, account, '/channels', {
    method: 'PATCH',
    body: JSON.stringify({ stream_title: title }),
  });
  if (!res.ok) {
    throw new KickApiError(res.status, `kick title update failed: ${await res.text()}`);
  }
}

/** GET /channels with no query returns the token owner's channel. The body also carries the
 * stream key, so only `stream.is_live` is read and nothing of it is ever logged. */
export async function isChannelLive(db: Database, account: KickAccount): Promise<boolean> {
  const res = await request(db, account, '/channels');
  if (!res.ok) throw new KickApiError(res.status, 'kick channel lookup failed');
  const body = (await res.json()) as { data?: Array<{ stream?: { is_live?: boolean } }> };
  return body.data?.[0]?.stream?.is_live === true;
}
