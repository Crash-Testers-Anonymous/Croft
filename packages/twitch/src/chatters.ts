/**
 * Twitch chat's JOIN lines carry no user id and are batched or dropped in busy channels, so watch
 * time comes from Get Chatters (scope moderator:read:chatters), asked on an interval while live.
 */
import { type Database, replaceChatters } from '@streamtool/db';
import { createLogger } from '@streamtool/shared';
import type { ApiClient } from '@twurple/api';

const log = createLogger('twitch');

export const CHATTERS_INTERVAL_MS = 60_000;
export const CHATTERS_SCOPE = 'moderator:read:chatters';

export class ChattersPoller {
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(
    private readonly db: Database,
    private readonly api: ApiClient,
    private readonly broadcasterId: string,
    private readonly moderatorId: string,
    private readonly isLive: () => boolean,
    private readonly replace = replaceChatters,
  ) {}

  start(): void {
    this.timer = setInterval(() => void this.tick(), CHATTERS_INTERVAL_MS);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  async tick(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      const chatters = this.isLive()
        ? await this.api.asUser(this.moderatorId, (ctx) =>
            ctx.chat.getChattersPaginated(this.broadcasterId).getAll(),
          )
        : [];
      await this.replace(
        this.db,
        'twitch',
        chatters.map((c) => ({
          userId: c.userId,
          username: c.userName,
          displayName: c.userDisplayName,
        })),
      );
    } catch (error) {
      log.warn('could not read who is in chat (is the account a moderator?)', { error });
    } finally {
      this.running = false;
    }
  }
}
