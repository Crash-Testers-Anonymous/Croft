/**
 * Guest streamers' channels for game effects (docs/features/game-effects.md): reads their public chat, and
 * their subs and channel point redemptions when they signed in. Everything is published with
 * `channel`, which sends it to the guest stream, so nothing else in Croft reacts to it.
 *
 * Polls guest_channels like connector.ts polls platform_accounts: a guest who stops sharing or whose
 * session ends is gone here within one poll.
 */
import { type Database, guestChannels, platformAccounts } from '@streamtool/db';
import {
  createLogger,
  decryptSecret,
  encryptSecret,
  type StreamEvent,
  TWITCH_GUEST_SCOPES,
} from '@streamtool/shared';
import { ApiClient } from '@twurple/api';
import { type AuthProvider, RefreshingAuthProvider } from '@twurple/auth';
import { ChatClient } from '@twurple/chat';
import { EventSubWsListener } from '@twurple/eventsub-ws';
import { and, eq, or } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import { chatDraft } from './chat.js';
import { trackMessageId } from './eventsub-id.js';
import * as normalize from './normalize.js';
import { publishEvent } from './redis.js';

const log = createLogger('twitch').child({ module: 'guests' });
const POLL_MS = 5000;

type Guest = typeof guestChannels.$inferSelect;
type Draft = Omit<StreamEvent, 'id' | 'timestamp'>;

/** Marks an event as a guest's. The only way events of a guest leave this file. */
export function guestDraft(guest: Pick<Guest, 'id' | 'login'>, draft: Draft): Draft {
  return { ...draft, channel: { kind: 'guest', guestId: guest.id, login: guest.login } };
}

interface Session {
  guest: Guest;
  signedIn: boolean;
  stop(): void;
}

export class GuestChannels {
  private readonly sessions = new Map<number, Session>();
  private timer: NodeJS.Timeout | null = null;
  private polling = false;
  private replies: ChatClient | null = null;

  constructor(
    private readonly db: Database,
    private readonly redis: Redis,
    private readonly botAuth: AuthProvider,
  ) {}

  start(): void {
    this.timer = setInterval(() => void this.poll(), POLL_MS);
    void this.poll();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    for (const id of [...this.sessions.keys()]) this.leave(id);
    this.replies?.quit();
    this.replies = null;
  }

  /** Answers in a guest's chat as the bot. Over a connection of its own, so that its rate limiter can
   * never hold up a message for our own chat. core limits how many there are. */
  async say(guestId: number, text: string): Promise<void> {
    const channel = await this.channelFor(guestId);
    if (!channel) return;
    if (!this.replies) {
      this.replies = new ChatClient({ authProvider: this.botAuth, authIntents: ['chat'] });
      this.replies.connect();
    }
    await this.replies.say(channel, text);
  }

  /** The guest's channel name when we may talk there: during the session, and while it is being
   * wound up, so viewers still hear that they got something back. */
  async channelFor(guestId: number): Promise<string | null> {
    const [row] = await this.db
      .select({ login: guestChannels.login })
      .from(guestChannels)
      .where(
        and(
          eq(guestChannels.id, guestId),
          or(eq(guestChannels.active, true), eq(guestChannels.removing, true)),
        ),
      );
    return row?.login ?? null;
  }

  async poll(): Promise<void> {
    if (this.polling) return;
    this.polling = true;
    try {
      const rows = await this.db.select().from(guestChannels).where(eq(guestChannels.active, true));
      const wanted = new Map(rows.map((g) => [g.id, g]));
      for (const [id, session] of this.sessions) {
        const now = wanted.get(id);
        const signedIn = !!now?.accessToken && !now.signInError;
        if (!now || signedIn !== session.signedIn) this.leave(id);
      }
      for (const guest of rows) {
        if (!this.sessions.has(guest.id)) await this.join(guest);
      }
    } catch (err) {
      log.error('guest channels could not be checked', { error: err });
    } finally {
      this.polling = false;
    }
  }

  private leave(id: number): void {
    this.sessions.get(id)?.stop();
    this.sessions.delete(id);
    log.info('left a guest channel', { guestId: String(id) });
  }

  private publish(guest: Guest, draft: Draft): void {
    publishEvent(this.redis, guestDraft(guest, draft)).catch((err) =>
      log.error('failed to publish a guest event', { error: err }),
    );
  }

  private async join(guest: Guest): Promise<void> {
    // Read-only and anonymous: this needs no permission from anybody.
    const chat = new ChatClient({ channels: [guest.login] });
    chat.onMessage((_channel, user, text, msg) => this.publish(guest, chatDraft(user, text, msg)));
    chat.onJoinFailure((_channel, reason) =>
      log.error('could not read a guest chat', { guestId: String(guest.id), reason }),
    );
    chat.connect();
    const signedIn = !!guest.accessToken && !guest.signInError;
    const listener = signedIn ? await this.listen(guest) : null;
    this.sessions.set(guest.id, {
      guest,
      signedIn,
      stop: () => {
        chat.quit();
        listener?.stop();
      },
    });
    log.info('joined a guest channel', { guestId: String(guest.id), signedIn });
  }

  private async listen(guest: Guest): Promise<EventSubWsListener | null> {
    const [app] = await this.db
      .select()
      .from(platformAccounts)
      .where(and(eq(platformAccounts.platform, 'twitch'), eq(platformAccounts.role, 'streamer')));
    const { accessToken, refreshToken, twitchUserId } = guest;
    if (!app?.oauthClientId || !app.oauthClientSecret) return null;
    if (!accessToken || !refreshToken || !twitchUserId) return null;

    const authProvider = new RefreshingAuthProvider({
      clientId: decryptSecret(app.oauthClientId),
      clientSecret: decryptSecret(app.oauthClientSecret),
    });
    authProvider.onRefresh((_userId, token) => {
      const patch = {
        accessToken: encryptSecret(token.accessToken),
        ...(token.refreshToken ? { refreshToken: encryptSecret(token.refreshToken) } : {}),
      };
      // Only while the session is on: a late refresh must not bring back a deleted sign-in.
      this.db
        .update(guestChannels)
        .set(patch)
        .where(and(eq(guestChannels.id, guest.id), eq(guestChannels.active, true)))
        .catch((err) => log.error('guest token could not be saved', { error: err }));
    });
    authProvider.onRefreshFailure((_userId, error) => {
      const code = (error as { statusCode?: number }).statusCode;
      if (code === undefined || code >= 500) {
        this.leave(guest.id); // Twitch was away; the next poll starts over
        return;
      }
      this.db
        .update(guestChannels)
        .set({ signInError: 'Twitch no longer accepts the sign-in. Send a new invite.' })
        .where(eq(guestChannels.id, guest.id))
        .catch((err) => log.error('guest state could not be saved', { error: err }));
    });
    authProvider.addUser(twitchUserId, {
      accessToken: decryptSecret(accessToken),
      refreshToken: decryptSecret(refreshToken),
      scope: TWITCH_GUEST_SCOPES,
      expiresIn: 0, // unknown, so it is refreshed first (see auth.ts)
      obtainmentTimestamp: 0,
    });
    const listener = new EventSubWsListener({ apiClient: new ApiClient({ authProvider }) });
    const eventId = trackMessageId(listener);
    const pass = (draft: Draft) =>
      this.publish(guest, { ...draft, data: { ...draft.data, eventId: eventId() } });
    listener.onChannelSubscription(twitchUserId, (e) => pass(normalize.subscribe(e)));
    listener.onChannelSubscriptionGift(twitchUserId, (e) => pass(normalize.subscribeGift(e)));
    listener.onChannelRedemptionAdd(twitchUserId, (e) => pass(normalize.redemptionAdd(e)));
    listener.start();
    return listener;
  }
}
