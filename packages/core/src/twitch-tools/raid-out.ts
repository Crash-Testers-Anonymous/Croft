/** Raid out (STREAM-24): pick a followed live channel, or let chat vote, then start the raid. */
import { type Database, schema } from '@streamtool/db';
import { createLogger } from '@streamtool/shared';
import { and, desc, eq, sql } from 'drizzle-orm';
import {
  CHAT_MAX_LENGTH,
  CHAT_PLATFORMS,
  createLock,
  fill,
  type Say,
  ToolError,
} from './common.js';
import type { RaidSettings } from './settings.js';
import { type LiveChannel, TwitchError, type TwitchTools } from './twitch-api.js';

const log = createLogger('core').child({ module: 'raid-out' });

export type RaidStatus = 'voting' | 'starting' | 'started' | 'cancelled' | 'failed';

export interface Raid {
  id: number;
  status: RaidStatus;
  candidates: LiveChannel[];
  targetLogin: string | null;
  endsAt: Date | null;
  error: string | null;
  updatedAt: Date;
}

export interface RaidStore {
  latest(): Promise<Raid | null>;
  /** null when a vote is already open. */
  insert(raid: Omit<Raid, 'id' | 'updatedAt'>): Promise<Raid | null>;
  /** Moves a raid on only if it still has `from`, so two callers cannot both act on it. */
  move(
    id: number,
    from: RaidStatus,
    patch: Partial<Raid> & { status: RaidStatus },
  ): Promise<boolean>;
  vote(raidId: number, platform: string, userId: string, choice: number): Promise<void>;
  tally(raidId: number): Promise<Map<number, number>>;
}

export interface RaidDeps {
  store: RaidStore;
  settings: () => Promise<RaidSettings>;
  twitch: TwitchTools;
  say: Say;
  now?: () => number;
}

/** A vote that should have ended this long ago is not acted on: the stream has moved on. */
const STALE_VOTE_MS = 2 * 60_000;
/** Twitch sends the raid by itself after about 90 s; cancelling later does nothing. */
const CANCEL_WINDOW_MS = 2 * 60_000;
const LOGIN_RE = /^[a-z0-9_]{1,25}$/;

export class RaidService {
  private readonly lock = createLock();
  private readonly now: () => number;

  constructor(private readonly deps: RaidDeps) {
    this.now = deps.now ?? Date.now;
  }

  /** Call once at boot: a raid cut off mid-start is not sent again, but can still be cancelled. */
  async recover(): Promise<void> {
    const raid = await this.deps.store.latest();
    if (raid?.status === 'starting') {
      await this.deps.store.move(raid.id, 'starting', {
        status: 'started',
        error: 'Croft restarted while starting the raid. Check Twitch.',
      });
    }
  }

  /** A raid Twitch is still counting down (or may be). */
  private counting(raid: Raid | null): boolean {
    return (
      raid?.status === 'starting' ||
      (raid?.status === 'started' && this.now() - raid.updatedAt.getTime() < CANCEL_WINDOW_MS)
    );
  }

  private async refuseWhileCounting(): Promise<void> {
    const raid = await this.deps.store.latest();
    if (this.counting(raid)) {
      throw new ToolError(`A raid on ${raid?.targetLogin} is counting down. Cancel it first.`);
    }
  }

  async followedLive(): Promise<LiveChannel[]> {
    const channels = await this.deps.twitch.followedLive();
    return channels.sort((a, b) => b.viewers - a.viewers);
  }

  async state(): Promise<{ raid: Raid | null; votes: number[] }> {
    const raid = await this.deps.store.latest();
    if (!raid) return { raid: null, votes: [] };
    const tally = await this.deps.store.tally(raid.id);
    return { raid, votes: raid.candidates.map((_, i) => tally.get(i) ?? 0) };
  }

  /** Candidates are the given logins, or else the most watched followed channels. */
  startVote(logins: string[] = []): Promise<Raid> {
    return this.lock(async () => {
      await this.refuseWhileCounting();
      const settings = await this.deps.settings();
      const live = await this.followedLive();
      const wanted = new Set(logins.map((l) => l.toLowerCase()));
      const candidates = (wanted.size ? live.filter((c) => wanted.has(c.login)) : live).slice(
        0,
        wanted.size ? 5 : settings.voteChoices,
      );
      if (candidates.length < 2) {
        throw new ToolError('A vote needs at least 2 followed channels that are live.');
      }
      const raid = await this.deps.store.insert({
        status: 'voting',
        candidates,
        targetLogin: null,
        endsAt: new Date(this.now() + settings.voteSeconds * 1000),
        error: null,
      });
      if (!raid) throw new ToolError('A raid vote is already open.');
      await this.announce(
        `Raid vote! Type !pick <number> (${settings.voteSeconds}s).`,
        candidates.map((c, i) => `${i + 1}. ${c.name} (${c.game || 'no category'}, ${c.viewers})`),
      );
      return raid;
    });
  }

  /** Silent on anything that is not a valid vote, so it can be a starter command. */
  async vote(platform: string, userId: string, choice: string | undefined): Promise<boolean> {
    const n = Number(choice);
    if (!userId || !Number.isInteger(n)) return false;
    const raid = await this.deps.store.latest();
    if (raid?.status !== 'voting' || n < 1 || n > raid.candidates.length) return false;
    if (raid.endsAt && raid.endsAt.getTime() < this.now()) return false;
    await this.deps.store.vote(raid.id, platform, userId, n - 1);
    return true;
  }

  async tick(): Promise<void> {
    await this.lock(async () => {
      const raid = await this.deps.store.latest();
      if (raid?.status !== 'voting' || !raid.endsAt || raid.endsAt.getTime() > this.now()) return;
      if (this.now() - raid.endsAt.getTime() > STALE_VOTE_MS) {
        await this.deps.store.move(raid.id, 'voting', {
          status: 'cancelled',
          error: 'The vote ended while Croft was not running.',
        });
        return;
      }
      const tally = await this.deps.store.tally(raid.id);
      let winner = -1;
      let best = 0;
      for (let i = 0; i < raid.candidates.length; i++) {
        const votes = tally.get(i) ?? 0;
        if (votes > best) {
          best = votes;
          winner = i;
        }
      }
      if (winner < 0) {
        await this.deps.store.move(raid.id, 'voting', {
          status: 'cancelled',
          error: 'Nobody voted.',
        });
        await this.announce('Raid vote closed with no votes, so no raid was started.');
        return;
      }
      const target = raid.candidates[winner];
      const claimed = await this.deps.store.move(raid.id, 'voting', {
        status: 'starting',
        targetLogin: target.login,
      });
      if (claimed) await this.launch(raid.id, target);
    });
  }

  /** The streamer picked a channel. Closes an open vote. */
  raid(login: string): Promise<Raid | null> {
    return this.lock(async () => {
      const name = login.trim().replace(/^@/, '').toLowerCase();
      if (!LOGIN_RE.test(name)) throw new ToolError('That is not a Twitch channel name.');
      const user = await this.deps.twitch.findUser(name);
      if (!user) throw new ToolError(`No Twitch channel named ${name}.`);
      await this.refuseWhileCounting();
      const open = await this.deps.store.latest();
      if (open?.status === 'voting') {
        await this.deps.store.move(open.id, 'voting', { status: 'cancelled', error: null });
      }
      const target = {
        userId: user.id,
        login: user.login,
        name: user.name,
        game: '',
        title: '',
        viewers: 0,
      };
      const row = await this.deps.store.insert({
        status: 'starting',
        candidates: [target],
        targetLogin: target.login,
        endsAt: null,
        error: null,
      });
      if (row) await this.launch(row.id, target);
      const { raid } = await this.state();
      if (raid?.status === 'failed') throw new ToolError(raid.error ?? 'The raid did not start.');
      return raid;
    });
  }

  /** Cancels an open vote, or a raid Twitch is still counting down. */
  cancel(): Promise<boolean> {
    return this.lock(async () => {
      const raid = await this.deps.store.latest();
      if (raid?.status === 'voting') {
        await this.deps.store.move(raid.id, 'voting', { status: 'cancelled', error: null });
        await this.announce('Raid vote cancelled.');
        return true;
      }
      if (raid && this.counting(raid)) {
        await this.deps.twitch.cancelRaid();
        await this.deps.store.move(raid.id, raid.status, { status: 'cancelled', error: null });
        await this.announce('Raid cancelled.');
        return true;
      }
      return false;
    });
  }

  /** The stream ended: an open vote has nowhere to go. */
  async onOffline(): Promise<void> {
    await this.lock(async () => {
      const raid = await this.deps.store.latest();
      if (raid?.status === 'voting') {
        await this.deps.store.move(raid.id, 'voting', {
          status: 'cancelled',
          error: 'The stream ended.',
        });
      }
    });
  }

  private async launch(id: number, target: LiveChannel): Promise<void> {
    try {
      await this.deps.twitch.startRaid(target.userId);
    } catch (err) {
      if (!(err instanceof TwitchError) || err.answered) return this.fail(id, target, err);
      // No answer is not a no. Asking again either starts it or is told it is already running.
      const again = await this.deps.twitch.startRaid(target.userId).then(
        () => null,
        (e: unknown) => e as Error,
      );
      if (again && !/already.*raid|raiding/i.test(again.message)) {
        if (!(again instanceof TwitchError) || again.answered) return this.fail(id, target, again);
        await this.deps.store.move(id, 'starting', {
          status: 'started',
          error: 'Twitch did not confirm the raid. Check Twitch; Cancel still works.',
        });
        return;
      }
    }
    await this.deps.store.move(id, 'starting', { status: 'started' });
    const settings = await this.deps.settings();
    const values = { channel: target.name, login: target.login };
    // Two messages so viewers can copy the second one whole.
    for (const template of [settings.announceMessage, settings.raidMessage]) {
      if (template) await this.safeSay(fill(template, values), ['twitch']);
    }
  }

  private async fail(id: number, target: LiveChannel, err: unknown): Promise<void> {
    const error = err instanceof Error ? err.message : 'The raid did not start.';
    log.warn('raid failed', { target: target.login, error: err });
    await this.deps.store.move(id, 'starting', { status: 'failed', error });
    await this.announce(`Could not start the raid on ${target.name}: ${error}`);
  }

  private async announce(head: string, items: string[] = []): Promise<void> {
    let line = head;
    for (const item of items) {
      if (line.length + item.length + 1 > CHAT_MAX_LENGTH) {
        await this.safeSay(line, CHAT_PLATFORMS);
        line = item;
      } else {
        line = `${line} ${item}`;
      }
    }
    await this.safeSay(line, CHAT_PLATFORMS);
  }

  /** A chat hiccup must never undo or repeat a raid. */
  private async safeSay(message: string, platforms: Parameters<Say>[1]): Promise<void> {
    await this.deps
      .say(message, platforms)
      .catch((err) => log.warn('chat send failed', { error: err }));
  }
}

export function pgRaidStore(db: Database): RaidStore {
  const { raids, raidVotes } = schema;
  return {
    async latest() {
      const [row] = await db.select().from(raids).orderBy(desc(raids.id)).limit(1);
      return (row as unknown as Raid | undefined) ?? null;
    },
    async insert(raid) {
      const [row] = await db
        .insert(raids)
        .values({ ...raid, candidates: raid.candidates as unknown as Record<string, unknown>[] })
        .onConflictDoNothing()
        .returning();
      return (row as unknown as Raid | undefined) ?? null;
    },
    async move(id, from, patch) {
      const { candidates: _ignored, id: _id, ...rest } = patch;
      const rows = await db
        .update(raids)
        .set({ ...rest, updatedAt: new Date() })
        .where(and(eq(raids.id, id), eq(raids.status, from)))
        .returning({ id: raids.id });
      return rows.length > 0;
    },
    async vote(raidId, platform, userId, choice) {
      await db
        .insert(raidVotes)
        .values({ raidId, platform, userId, choice })
        .onConflictDoUpdate({
          target: [raidVotes.raidId, raidVotes.platform, raidVotes.userId],
          set: { choice },
        });
    },
    async tally(raidId) {
      const rows = await db
        .select({ choice: raidVotes.choice, count: sql<number>`count(*)::int` })
        .from(raidVotes)
        .where(eq(raidVotes.raidId, raidId))
        .groupBy(raidVotes.choice);
      return new Map(rows.map((r) => [r.choice, r.count]));
    },
  };
}
