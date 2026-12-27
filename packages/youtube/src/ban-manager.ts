/**
 * YouTube has no native "timeout" like Twitch's — mod.timeout is implemented
 * as a temporary liveChatBan plus our own scheduled removal, persisted so a
 * service restart can't leave someone banned forever. This limitation (no
 * true timeout primitive) must be surfaced in the Dashboard, not silently
 * papered over — see setup-docs.ts.
 */
import type { Database } from '@streamtool/db';
import { createLogger } from '@streamtool/shared';
import type { GoogleAccountAuth } from './google-auth.js';
import * as repo from './repo.js';
import { deleteLiveChatBan, insertLiveChatBan } from './youtube-api.js';

const log = createLogger('youtube');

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
    const apiDuration = Math.min(durationSec, MAX_API_BAN_DURATION_SEC);
    const ban = await insertLiveChatBan(auth.youtube, liveChatId, userId, {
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

  /** Clears every scheduled removal timer without lifting the bans — call on teardown so a later connect() → recoverPending() doesn't re-schedule duplicates alongside still-running timers. */
  stopAll(): void {
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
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

  /** Lifts every timed ban of one viewer. Permanent bans are not recorded and stay. */
  async liftForUser(auth: GoogleAccountAuth, userId: string): Promise<void> {
    for (const row of await repo.loadPendingTimedBans(this.db)) {
      if (row.bannedUserId === userId) await this.liftEarly(auth, row.banId);
    }
  }

  private schedule(auth: GoogleAccountAuth, rowId: number, banId: string, delayMs: number): void {
    if (delayMs > MAX_TIMER_DELAY_MS) {
      // Can't set a single timer this far out (32-bit setTimeout overflow).
      // Wait out one full clamp window, then re-arm for whatever remains —
      // treating the clamp as terminal here would fire lift() (un-banning
      // the user) after ~24.8 days regardless of the actual expiry.
      const timer = setTimeout(() => {
        this.schedule(auth, rowId, banId, delayMs - MAX_TIMER_DELAY_MS);
      }, MAX_TIMER_DELAY_MS);
      timer.unref();
      this.timers.set(rowId, timer);
      return;
    }
    const timer = setTimeout(() => {
      this.lift(auth, rowId, banId).catch((err) =>
        log.error('failed to lift timed ban', { banId, error: err }),
      );
    }, delayMs);
    timer.unref();
    this.timers.set(rowId, timer);
  }

  private async lift(auth: GoogleAccountAuth, rowId: number, banId: string): Promise<void> {
    try {
      await deleteLiveChatBan(auth.youtube, banId);
    } catch (err) {
      // Already-expired/removed bans 404 here — that's the desired end state, not a failure.
      log.warn('deleteLiveChatBan during scheduled removal', {
        banId,
        error: (err as Error).message,
      });
    }
    await repo.markTimedBanLifted(this.db, rowId);
    this.timers.delete(rowId);
  }
}
