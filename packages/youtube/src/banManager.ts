/**
 * YouTube has no native "timeout" like Twitch's — mod.timeout is implemented
 * as a temporary liveChatBan plus our own scheduled removal, persisted so a
 * service restart can't leave someone banned forever. This limitation (no
 * true timeout primitive) must be surfaced in the Dashboard, not silently
 * papered over — see SETUP.md.
 */
import type { Database } from '@streamtool/db';
import type { GoogleAccountAuth } from './googleAuth.js';
import * as repo from './repo.js';
import { deleteLiveChatBan, insertLiveChatBan } from './youtubeApi.js';

/** liveChatBans' own `temporary` type caps banDurationSeconds at 24h; our scheduled removal covers longer requests. */
const MAX_API_BAN_DURATION_SEC = 86_400;

/** setTimeout's delay is a 32-bit signed int (~24.8 days); clamp so long timeouts don't overflow. */
const MAX_TIMER_DELAY_MS = 2_147_483_647;

export class BanManager {
  private readonly timers = new Map<number, NodeJS.Timeout>();

  constructor(private readonly db: Database) {}

  /** Re-schedules removal for bans left pending across a restart. Call once at startup. */
  async recoverPending(auth: GoogleAccountAuth): Promise<void> {
    const rows = await repo.loadPendingTimedBans(this.db);
    const now = Date.now();
    for (const row of rows) {
      const remainingMs = row.expiresAt.getTime() - now;
      if (remainingMs <= 0) {
        await this.lift(auth, row.id, row.banId);
      } else {
        this.schedule(auth, row.id, row.banId, remainingMs);
      }
    }
  }

  async timeoutUser(
    auth: GoogleAccountAuth,
    liveChatId: string,
    userId: string,
    username: string,
    durationSec: number,
  ): Promise<void> {
    const token = await auth.getAccessToken();
    const apiDuration = Math.min(durationSec, MAX_API_BAN_DURATION_SEC);
    const ban = await insertLiveChatBan(token, liveChatId, userId, {
      type: 'temporary',
      durationSeconds: apiDuration,
    });
    const expiresAt = new Date(Date.now() + durationSec * 1000);
    const row = await repo.insertTimedBan(this.db, {
      liveChatId,
      banId: ban.id,
      bannedUserId: userId,
      bannedUsername: username,
      expiresAt,
    });
    // Our own removal is authoritative even though the API's own
    // banDurationSeconds will also expire it around `apiDuration` as a
    // fallback if this process restarts before recoverPending() re-arms it.
    this.schedule(auth, row.id, ban.id, durationSec * 1000);
  }

  /** mod.unban — lifts a timed ban early given the YouTube ban resource id. */
  async liftEarly(auth: GoogleAccountAuth, banId: string): Promise<void> {
    const [row] = await repo.findPendingTimedBanByBanId(this.db, banId);
    if (!row) return;
    const timer = this.timers.get(row.id);
    if (timer) clearTimeout(timer);
    this.timers.delete(row.id);
    await this.lift(auth, row.id, banId);
  }

  private schedule(auth: GoogleAccountAuth, rowId: number, banId: string, delayMs: number): void {
    const clamped = Math.min(delayMs, MAX_TIMER_DELAY_MS);
    const timer = setTimeout(() => {
      this.lift(auth, rowId, banId).catch((err) =>
        console.error(`[youtube] failed to lift timed ban ${banId}:`, err),
      );
    }, clamped);
    timer.unref();
    this.timers.set(rowId, timer);
  }

  private async lift(auth: GoogleAccountAuth, rowId: number, banId: string): Promise<void> {
    try {
      const token = await auth.getAccessToken();
      await deleteLiveChatBan(token, banId);
    } catch (err) {
      // Already-expired/removed bans 404 here — that's the desired end state, not a failure.
      console.warn(
        `[youtube] deleteLiveChatBan(${banId}) during scheduled removal: ${(err as Error).message}`,
      );
    }
    await repo.markTimedBanLifted(this.db, rowId);
    this.timers.delete(rowId);
  }
}
