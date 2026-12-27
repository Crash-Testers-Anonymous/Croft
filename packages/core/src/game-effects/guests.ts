/**
 * Guest streamers (STREAM-57): invite, sign-in with Twitch, session, and removing everything
 * afterwards. Tokens are encrypted like every other account; invite and stop links are stored as
 * hashes only.
 */
import { createHash, randomBytes } from 'node:crypto';
import { type Database, gameEffectRequests, guestChannels, platformAccounts } from '@streamtool/db';
import {
  createLogger,
  decryptSecret,
  EVENTS_DLQ_STREAM,
  encryptSecret,
  findGamePack,
  GUEST_EVENTS_STREAM,
  isPlayerName,
  TWITCH_GUEST_SCOPES,
} from '@streamtool/shared';
import { and, asc, eq, gt } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import { countOpen, type Guest, getGame, getSettings, lastStreamEnd } from './store.js';

const log = createLogger('core').child({ module: 'guests' });

const TWITCH_ID_URL = process.env.TWITCH_ID_URL ?? 'https://id.twitch.tv';
const TWITCH_API_URL = process.env.TWITCH_API_URL ?? 'https://api.twitch.tv';
const REQUEST_TIMEOUT_MS = 6000;
/** A short drop of the stream does not end the session. */
const OFFLINE_GRACE_MS = 10 * 60_000;
const NEVER_LIVE_MS = 24 * 60 * 60_000;
const REVOKE_GIVE_UP_MS = 60 * 60_000;
const LOGIN_RE = /^[a-z0-9_]{3,25}$/;

export class GuestError extends Error {}

const hash = (token: string) => createHash('sha256').update(token).digest('hex');
const newToken = () => randomBytes(32).toString('base64url');

export function parseLogin(raw: string): string {
  const login = raw
    .trim()
    .toLowerCase()
    .replace(/^(https?:\/\/)?(www\.)?twitch\.tv\//, '')
    .replace(/^@/, '')
    .replace(/[/?#].*$/, '');
  if (!LOGIN_RE.test(login)) throw new GuestError('That is not a Twitch channel name.');
  return login;
}

export async function listGuests(db: Database): Promise<Guest[]> {
  return db.select().from(guestChannels).orderBy(asc(guestChannels.id));
}

export async function activeGuests(db: Database): Promise<Guest[]> {
  return db.select().from(guestChannels).where(eq(guestChannels.active, true));
}

export async function activeGuest(db: Database, id: number): Promise<Guest | null> {
  const [row] = await db
    .select()
    .from(guestChannels)
    .where(and(eq(guestChannels.id, id), eq(guestChannels.active, true)));
  return row ? row : null;
}

/** Adds a guest for this session, or starts a new session with a regular. */
export async function startSession(
  db: Database,
  input: { login: string; playerName?: string | null; regular?: boolean },
): Promise<Guest> {
  const login = parseLogin(input.login);
  await checkPlayerName(db, input.playerName);
  const [known] = await db.select().from(guestChannels).where(eq(guestChannels.login, login));
  if (known?.removing) {
    throw new GuestError(
      'The last session with this guest is still being cleaned up. Try again in a minute.',
    );
  }
  const session = { active: true, seenLive: false, startedAt: new Date(), endedAt: null };
  const [row] = known
    ? await db
        .update(guestChannels)
        .set({
          ...session,
          playerName: input.playerName ?? known.playerName,
          regular: input.regular ?? known.regular,
        })
        .where(eq(guestChannels.id, known.id))
        .returning()
    : await db
        .insert(guestChannels)
        .values({
          ...session,
          login,
          playerName: input.playerName ?? null,
          regular: input.regular ?? false,
        })
        .returning();
  return row;
}

export async function updateGuest(
  db: Database,
  id: number,
  patch: Partial<Pick<Guest, 'playerName' | 'regular'>>,
): Promise<void> {
  await checkPlayerName(db, patch.playerName);
  const [guest] = await db
    .update(guestChannels)
    .set(patch)
    .where(eq(guestChannels.id, id))
    .returning();
  // Outside a session only regulars are kept, so this is the same as removing them.
  if (guest && !guest.active && !guest.regular) await endSession(db, id, true);
}

/** A name that cannot work would only show when somebody has paid. */
export async function checkPlayerName(db: Database, name: string | null | undefined) {
  if (!name) return;
  const { activeGameId } = await getSettings(db);
  const game = activeGameId === null ? null : await getGame(db, activeGameId);
  const pack = game && findGamePack(game.packId);
  if (!isPlayerName(name, pack?.playerPattern ?? '[A-Za-z0-9_.-]{1,64}')) {
    throw new GuestError(`Player name: ${pack?.playerHelp ?? 'letters, numbers, _ . and -'}`);
  }
}

/** A new link; an older one for the same guest stops working. */
export async function createInvite(
  db: Database,
  id: number,
  hours: number,
): Promise<{ url: string; expiresAt: Date }> {
  const { publicUrl } = await getSettings(db);
  if (!publicUrl) {
    throw new GuestError(
      'Fill in the public address first; the guest has to be able to open the link.',
    );
  }
  const token = newToken();
  const expiresAt = new Date(Date.now() + hours * 60 * 60_000);
  const [row] = await db
    .update(guestChannels)
    .set({ inviteHash: hash(token), inviteExpiresAt: expiresAt })
    .where(and(eq(guestChannels.id, id), eq(guestChannels.active, true)))
    .returning();
  if (!row) throw new GuestError('Start the session with this guest first.');
  return { url: `${publicUrl}/guest/${token}`, expiresAt };
}

async function byInvite(db: Database, token: string): Promise<Guest | null> {
  const [row] = await db
    .select()
    .from(guestChannels)
    .where(
      and(
        eq(guestChannels.inviteHash, hash(token)),
        gt(guestChannels.inviteExpiresAt, new Date()),
        eq(guestChannels.active, true),
      ),
    );
  return row ? row : null;
}

/** The streamer's own Twitch app; a guest authorises that one, for the guest scopes only. */
async function hostApp(db: Database) {
  const [row] = await db
    .select()
    .from(platformAccounts)
    .where(and(eq(platformAccounts.platform, 'twitch'), eq(platformAccounts.role, 'streamer')));
  if (!row?.oauthClientId || !row.oauthClientSecret) {
    throw new GuestError('The host has not connected Twitch yet.');
  }
  return {
    clientId: decryptSecret(row.oauthClientId),
    clientSecret: decryptSecret(row.oauthClientSecret),
    host: row.username ?? 'the host',
  };
}

async function redirectUri(db: Database): Promise<string> {
  return `${(await getSettings(db)).publicUrl}/guest/callback`;
}

/** What the invite page shows, and where its button goes. Opening the page uses nothing up. */
export async function readInvite(db: Database, token: string, state: string) {
  const guest = await byInvite(db, token);
  if (!guest) return null;
  const app = await hostApp(db);
  const params = new URLSearchParams({
    client_id: app.clientId,
    redirect_uri: await redirectUri(db),
    response_type: 'code',
    scope: TWITCH_GUEST_SCOPES.join(' '),
    state,
    force_verify: 'true',
  });
  return {
    host: app.host,
    login: guest.login,
    regular: guest.regular,
    expiresAt: guest.inviteExpiresAt,
    authorizeUrl: `https://id.twitch.tv/oauth2/authorize?${params}`,
  };
}

async function twitch(url: string, init: RequestInit): Promise<Response> {
  return fetch(url, { ...init, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
}

/** Finishes the sign-in. The invite is used up here, in one conditional update, so a link works for
 * one sign-in even when two arrive together. Returns the token of the guest's own page. */
export async function acceptInvite(db: Database, token: string, code: string): Promise<string> {
  const guest = await byInvite(db, token);
  if (!guest) throw new GuestError('This invite was already used or has expired.');
  const app = await hostApp(db);
  const tokenRes = await twitch(`${TWITCH_ID_URL}/oauth2/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: app.clientId,
      client_secret: app.clientSecret,
      code,
      grant_type: 'authorization_code',
      redirect_uri: await redirectUri(db),
    }),
  });
  if (!tokenRes.ok) throw new GuestError('Twitch did not accept the sign-in. Please try again.');
  const tokens = (await tokenRes.json()) as { access_token: string; refresh_token: string };

  const userRes = await twitch(`${TWITCH_API_URL}/helix/users`, {
    headers: { authorization: `Bearer ${tokens.access_token}`, 'client-id': app.clientId },
  });
  const user = userRes.ok
    ? (
        (await userRes.json()) as {
          data?: Array<{ id: string; login: string; display_name: string }>;
        }
      ).data?.[0]
    : undefined;
  const wrong = !user
    ? 'Twitch did not say who you are. Please try again.'
    : user.login.toLowerCase() !== guest.login
      ? `This invite is for ${guest.login}, but you signed in as ${user.login}.`
      : null;
  if (wrong || !user) {
    await revoke(app.clientId, tokens.access_token);
    throw new GuestError(wrong ?? '');
  }

  const manage = newToken();
  const [saved] = await db
    .update(guestChannels)
    .set({
      inviteHash: null,
      inviteExpiresAt: null,
      manageHash: hash(manage),
      accessToken: encryptSecret(tokens.access_token),
      refreshToken: encryptSecret(tokens.refresh_token),
      twitchUserId: user.id,
      displayName: user.display_name,
      signInError: null,
    })
    .where(
      and(
        eq(guestChannels.id, guest.id),
        eq(guestChannels.inviteHash, hash(token)),
        eq(guestChannels.active, true),
      ),
    )
    .returning();
  if (!saved) {
    await revoke(app.clientId, tokens.access_token);
    throw new GuestError('This invite was already used or has expired.');
  }
  log.info('guest signed in', { guestId: guest.id });
  return manage;
}

export async function guestByManageToken(db: Database, token: string): Promise<Guest | null> {
  const [row] = await db
    .select()
    .from(guestChannels)
    .where(and(eq(guestChannels.manageHash, hash(token)), eq(guestChannels.removing, false)));
  return row ? row : null;
}

/** Ends the session at once. A regular keeps the row and the sign-in unless `forget`. */
export async function endSession(db: Database, id: number, forget: boolean): Promise<void> {
  const [guest] = await db.select().from(guestChannels).where(eq(guestChannels.id, id));
  if (!guest) return;
  await db
    .update(guestChannels)
    .set({
      active: false,
      removing: forget || !guest.regular,
      inviteHash: null,
      inviteExpiresAt: null,
      endedAt: guest.endedAt ?? new Date(),
    })
    .where(eq(guestChannels.id, id));
}

async function revoke(
  clientId: string,
  accessToken: string,
): Promise<'revoked' | 'invalid' | 'unreachable'> {
  try {
    const res = await twitch(`${TWITCH_ID_URL}/oauth2/revoke`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: clientId, token: accessToken }),
    });
    return res.ok ? 'revoked' : res.status < 500 ? 'invalid' : 'unreachable';
  } catch (err) {
    log.warn('could not reach Twitch to revoke a guest sign-in', { error: err });
    return 'unreachable';
  }
}

/** An expired access token cannot be revoked, but its refresh token would still work: get a fresh
 * pair and revoke that. True when nothing usable is left at Twitch. */
async function revokeAll(db: Database, guest: Guest): Promise<boolean> {
  const { clientId, clientSecret } = await hostApp(db);
  const first = await revoke(clientId, decryptSecret(guest.accessToken ?? ''));
  if (first !== 'invalid' || !guest.refreshToken) return first !== 'unreachable';
  const res = await twitch(`${TWITCH_ID_URL}/oauth2/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      grant_type: 'refresh_token',
      refresh_token: decryptSecret(guest.refreshToken),
    }),
  });
  if (!res.ok) return res.status < 500; // refused: the guest already disconnected us at Twitch
  const { access_token: fresh } = (await res.json()) as { access_token: string };
  return (await revoke(clientId, fresh)) !== 'unreachable';
}

const revokeAfter = new Map<number, number>();

/** Called with every tick: ends sessions when the stream is over, and removes finished guests. */
export async function keepSessions(
  db: Database,
  redis: Redis,
  live: boolean,
  leaveMs: number,
  now = new Date(),
): Promise<void> {
  const all = await listGuests(db);
  if (all.length === 0) return;
  for (const guest of all) {
    if (guest.active) {
      if (live && !guest.seenLive) {
        await db
          .update(guestChannels)
          .set({ seenLive: true })
          .where(eq(guestChannels.id, guest.id));
      } else if (!live) {
        const end = guest.seenLive ? await lastStreamEnd(db) : null;
        const over = end
          ? now.getTime() - end.getTime() > OFFLINE_GRACE_MS
          : now.getTime() - guest.startedAt.getTime() > NEVER_LIVE_MS;
        if (over) await endSession(db, guest.id, false);
      }
    } else if (guest.removing) {
      await removeGuest(db, redis, guest, leaveMs, now);
    }
  }
}

/** Takes a guest's events out of Valkey: the guest stream, the dead letters and the retry list. */
async function deleteEvents(redis: Redis, guestId: number): Promise<void> {
  const theirs = (json: string | undefined): boolean => {
    try {
      const parsed = JSON.parse(json ?? '');
      return (parsed.event ?? parsed).channel?.guestId === guestId;
    } catch {
      return false;
    }
  };
  for (const stream of [GUEST_EVENTS_STREAM, EVENTS_DLQ_STREAM]) {
    for (let from = '-'; ; ) {
      const entries = await redis.xrange(stream, from, '+', 'COUNT', 500);
      const ids = entries
        .filter(([, fields]) => theirs(fields[fields.indexOf('data') + 1]))
        .map(([id]) => id);
      if (ids.length > 0) await redis.xdel(stream, ...ids);
      if (entries.length < 500) break;
      from = `(${entries[entries.length - 1][0]}`;
    }
  }
  for (const entry of await redis.lrange('streamtool:game-effects:retry', 0, -1)) {
    if (theirs(entry)) await redis.lrem('streamtool:game-effects:retry', 1, entry);
  }
}

async function removeGuest(
  db: Database,
  redis: Redis,
  guest: Guest,
  leaveMs: number,
  now: Date,
): Promise<void> {
  if (guest.accessToken) {
    if ((revokeAfter.get(guest.id) ?? 0) > now.getTime()) return;
    const endedFor = now.getTime() - (guest.endedAt ?? now).getTime();
    let revoked = false;
    try {
      revoked = await revokeAll(db, guest);
    } catch (err) {
      log.error('guest sign-in could not be revoked', { guestId: guest.id, error: err });
    }
    if (!revoked && endedFor < REVOKE_GIVE_UP_MS) {
      revokeAfter.set(guest.id, now.getTime() + 60_000);
      return;
    }
    revokeAfter.delete(guest.id);
    await db
      .update(guestChannels)
      .set({ accessToken: null, refreshToken: null })
      .where(eq(guestChannels.id, guest.id));
  }
  // Their requests go with the row, so first everything has to be undone and given back.
  if ((await countOpen(db, { guestId: guest.id })) > 0) return;
  // The Twitch service notices a moment later; what it still sends must not stay behind.
  if (now.getTime() - (guest.endedAt ?? now).getTime() < leaveMs) return;
  await deleteEvents(redis, guest.id);
  await db.delete(gameEffectRequests).where(eq(gameEffectRequests.guestId, guest.id));
  await db.delete(guestChannels).where(eq(guestChannels.id, guest.id));
  log.info('guest removed', { guestId: guest.id });
}

/** For the dashboard and the guest's own page: never the tokens. */
export function guestView(guest: Guest) {
  return {
    id: guest.id,
    login: guest.login,
    name: guest.displayName ?? guest.login,
    playerName: guest.playerName,
    regular: guest.regular,
    active: guest.active,
    removing: guest.removing,
    signedIn: guest.accessToken !== null,
    signInError: guest.signInError,
    inviteOpenUntil: guest.inviteHash ? guest.inviteExpiresAt : null,
    startedAt: guest.startedAt,
  };
}
