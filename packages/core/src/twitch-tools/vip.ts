/**
 * Temporary VIP (STREAM-33). Every VIP Croft gives is a row written before Twitch is asked, so it
 * is taken away on time even across a restart. Croft only ever removes VIPs it has a row for, and
 * refuses anyone who is VIP already so it cannot end up owning one it did not give.
 */
import { type Database, schema } from '@streamtool/db';
import { createLogger } from '@streamtool/shared';
import { asc, desc, eq, inArray } from 'drizzle-orm';
import { createLock, type Say, ToolError } from './common.js';
import type { VipSettings } from './settings.js';
import { TwitchError, type TwitchTools } from './twitch-api.js';

const log = createLogger('core').child({ module: 'temp-vip' });

/** Twitch never answered; the payment is kept until the tick knows what happened. */
class PendingGrant extends Error {}

export type Refund =
  | { kind: 'points'; platform: string; userId: string; username: string; cost: number }
  | { kind: 'twitch'; rewardId: string; redemptionId: string };

export type VipStatus = 'pending' | 'active' | 'removed' | 'revoked';

export interface TempVip {
  id: number;
  userId: string;
  username: string;
  status: VipStatus;
  expiresAt: Date;
  refund: Refund | null;
  lastError: string | null;
  grantedAt: Date;
}

export interface VipStore {
  /** Rows that are pending or active. */
  open(): Promise<TempVip[]>;
  recent(limit: number): Promise<TempVip[]>;
  insert(row: Pick<TempVip, 'userId' | 'username' | 'expiresAt' | 'refund'>): Promise<TempVip>;
  update(id: number, patch: Partial<TempVip>): Promise<void>;
}

export interface VipDeps {
  store: VipStore;
  settings: () => Promise<VipSettings>;
  twitch: TwitchTools;
  say: Say;
  hasScope: (scope: string) => Promise<boolean>;
  refundPoints: (refund: Extract<Refund, { kind: 'points' }>) => Promise<unknown>;
  now?: () => number;
}

export interface Viewer {
  platform: string;
  userId: string;
  username: string;
}

const MINUTE = 60_000;
/** A grant still unconfirmed after this long is checked against Twitch. */
const PENDING_GRACE_MS = MINUTE;
const TICK_EVERY_MS = 15_000;
const SCOPE = 'channel:manage:vips';

export function duration(ms: number): string {
  const minutes = Math.max(1, Math.ceil(ms / MINUTE));
  const d = Math.floor(minutes / 1440);
  const h = Math.floor((minutes % 1440) / 60);
  const m = minutes % 60;
  return [d && `${d}d`, h && `${h}h`, m && `${m}m`].filter(Boolean).join(' ');
}

export class VipService {
  private readonly lock = createLock();
  private readonly now: () => number;
  private tickedAt = Number.NEGATIVE_INFINITY;

  constructor(private readonly deps: VipDeps) {
    this.now = deps.now ?? Date.now;
  }

  async state() {
    return { open: await this.deps.store.open(), recent: await this.deps.store.recent(20) };
  }

  /**
   * Gives (or extends) VIP and tells chat how it went. A refusal returns false and hands back
   * whatever was paid.
   */
  /** `begin` is called once the VIP is stored: from there tick() settles it, and it must not be given
   * again. */
  grant(
    viewer: Viewer,
    options: { minutes?: number; refund?: Refund; begin?: () => void } = {},
  ): Promise<boolean> {
    return this.lock(async () => {
      const refund = options.refund ?? null;
      try {
        const until = await this.give(viewer, options.minutes, refund, options.begin);
        await this.settle(refund, 'fulfilled');
        await this.safeSay(
          `@${viewer.username} has VIP for ${duration(until.getTime() - this.now())}.`,
        );
        return true;
      } catch (err) {
        if (err instanceof PendingGrant) {
          await this.safeSay(
            `@${viewer.username} Twitch has not answered yet. Croft will check again shortly.`,
          );
          return false;
        }
        if (!(err instanceof ToolError)) throw err;
        const returned = await this.settle(refund, 'canceled');
        const note = !refund
          ? ''
          : returned
            ? ' Your points were returned.'
            : ' A mod should refund the points.';
        await this.safeSay(`@${viewer.username} ${err.message}${note}`);
        return false;
      }
    });
  }

  private async give(
    viewer: Viewer,
    requested: number | undefined,
    refund: Refund | null,
    begin = () => {},
  ): Promise<Date> {
    const settings = await this.deps.settings();
    if (!settings.enabled) throw new ToolError('temporary VIP is switched off.');
    if (viewer.platform !== 'twitch') throw new ToolError('VIP only exists on Twitch.');
    if (!viewer.userId) throw new ToolError('Twitch did not say who you are.');
    if (!(await this.deps.hasScope(SCOPE))) {
      throw new ToolError('Croft is not allowed to give VIP yet (reconnect Twitch).');
    }
    const asked = Number(requested) > 0 ? Number(requested) : settings.defaultMinutes;
    const minutes = Math.min(asked, settings.maxMinutes);
    const open = await this.deps.store.open();
    const mine = open.find((v) => v.userId === viewer.userId);

    if (mine) {
      if (mine.status !== 'active') throw new ToolError('your VIP is still being set up.');
      if (!settings.stacking) throw new ToolError('you already have VIP.');
      const from = Math.max(mine.expiresAt.getTime(), this.now());
      const until = Math.min(from + minutes * MINUTE, this.now() + settings.maxMinutes * MINUTE);
      if (until <= mine.expiresAt.getTime()) {
        throw new ToolError('you already have the longest VIP time.');
      }
      await this.deps.store.update(mine.id, { expiresAt: new Date(until) });
      begin();
      return new Date(until);
    }

    if (open.length >= settings.slots) throw new ToolError('all temporary VIP slots are taken.');
    let already: boolean;
    try {
      already = await this.deps.twitch.isVip(viewer.userId);
    } catch (err) {
      log.warn('could not check VIP status', { error: err });
      throw new ToolError('Twitch could not be reached, try again later.');
    }
    if (already) throw new ToolError('you are already a VIP.');

    const expiresAt = new Date(this.now() + minutes * MINUTE);
    const row = await this.deps.store.insert({
      userId: viewer.userId,
      username: viewer.username,
      expiresAt,
      refund,
    });
    begin();
    try {
      await this.deps.twitch.addVip(viewer.userId);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'request failed';
      if (err instanceof TwitchError && err.answered) {
        await this.deps.store.update(row.id, { status: 'removed', lastError: message });
        throw new ToolError(`Twitch refused: ${message}.`);
      }
      // No answer: it may or may not have happened. The tick finds out.
      log.warn('VIP grant unconfirmed', { error: err });
      await this.deps.store.update(row.id, { lastError: message });
      if (!(await this.deps.twitch.isVip(viewer.userId).catch(() => false))) {
        throw new PendingGrant();
      }
    }
    await this.deps.store.update(row.id, { status: 'active', lastError: null });
    return expiresAt;
  }

  async check(viewer: Viewer, target?: string): Promise<void> {
    if (!(await this.deps.settings()).enabled) return;
    const asked = target?.replace(/^@/, '');
    // The bot repeats this, so anything that is not a Twitch name is ignored.
    if (asked && !/^[a-z0-9_]{1,25}$/i.test(asked)) return;
    const name = asked?.toLowerCase();
    const row = (await this.deps.store.open()).find((v) =>
      name
        ? v.username.toLowerCase() === name
        : viewer.platform === 'twitch' && v.userId === viewer.userId,
    );
    const who = asked || viewer.username;
    await this.safeSay(
      row
        ? `@${who} has VIP for another ${duration(row.expiresAt.getTime() - this.now())}.`
        : `@${who} has no temporary VIP.`,
    );
  }

  /** The dashboard's "remove now". */
  removeNow(id: number): Promise<void> {
    return this.lock(async () => {
      const row = (await this.deps.store.open()).find((v) => v.id === id);
      if (!row) throw new ToolError('That VIP has already ended.');
      await this.deps.store.update(row.id, { expiresAt: new Date(this.now()) });
      // A grant Twitch never confirmed: find out first, and hand back the payment if it failed.
      if (row.status === 'pending') {
        const given = await this.resolvePending(row);
        if (given === null) {
          throw new ToolError('Twitch could not be reached. Croft will keep trying.');
        }
        if (!given) return;
      }
      const problem = await this.takeAway(row);
      if (problem) throw new ToolError(`${problem} Croft will keep trying.`);
    });
  }

  extend(id: number, minutes: number): Promise<void> {
    return this.lock(async () => {
      const row = (await this.deps.store.open()).find((v) => v.id === id);
      if (!row) throw new ToolError('That VIP has already ended.');
      if (!(minutes > 0)) throw new ToolError('Give a number of minutes.');
      const { maxMinutes } = await this.deps.settings();
      const from = Math.max(row.expiresAt.getTime(), this.now());
      const until = Math.min(from + minutes * MINUTE, this.now() + maxMinutes * MINUTE);
      await this.deps.store.update(row.id, { expiresAt: new Date(until) });
    });
  }

  /** Someone took the VIP away outside Croft. A late event about an old one is ignored. */
  onRemoved(userId: string): Promise<void> {
    return this.lock(async () => {
      const row = (await this.deps.store.open()).find((v) => v.userId === userId);
      if (!row || (await this.deps.twitch.isVip(userId))) return;
      await this.deps.store.update(row.id, { status: 'revoked' });
    });
  }

  /** Takes away what has run out (also what ran out while Croft was down). */
  async tick(): Promise<void> {
    if (this.now() - this.tickedAt < TICK_EVERY_MS) return;
    this.tickedAt = this.now();
    await this.lock(async () => {
      for (const row of await this.deps.store.open()) {
        const expired = row.expiresAt.getTime() <= this.now();
        if (row.status === 'pending' && this.now() - row.grantedAt.getTime() > PENDING_GRACE_MS) {
          await this.resolvePending(row);
        } else if (row.status === 'active' && expired) {
          await this.takeAway(row);
        }
      }
    });
  }

  /** Whether the VIP turned out to be given; null when Twitch could not be asked. */
  private async resolvePending(row: TempVip): Promise<boolean | null> {
    try {
      const given = await this.deps.twitch.isVip(row.userId);
      await this.deps.store.update(
        row.id,
        given ? { status: 'active', lastError: null } : { status: 'removed' },
      );
      await this.settle(row.refund, given ? 'fulfilled' : 'canceled');
      return given;
    } catch (err) {
      log.warn('could not check an unconfirmed VIP', { error: err });
      return null;
    }
  }

  /** Returns what went wrong, leaving the row open so the next tick tries again. */
  private async takeAway(row: TempVip): Promise<string | null> {
    try {
      if (!(await this.deps.twitch.isVip(row.userId))) {
        await this.deps.store.update(row.id, { status: 'revoked', lastError: null });
        return null;
      }
      await this.deps.twitch.removeVip(row.userId);
      await this.deps.store.update(row.id, { status: 'removed', lastError: null });
      return null;
    } catch (err) {
      const message = err instanceof Error ? err.message : 'request failed';
      log.warn('could not remove a VIP', { user: row.username, error: err });
      await this.deps.store.update(row.id, { lastError: message });
      return `Could not remove VIP: ${message}.`;
    }
  }

  /** Returns false when the refund could not be made. */
  private async settle(refund: Refund | null, status: 'fulfilled' | 'canceled'): Promise<boolean> {
    if (!refund) return true;
    try {
      if (refund.kind === 'twitch') {
        await this.deps.twitch.setRedemption(refund.rewardId, refund.redemptionId, status);
      } else if (status === 'canceled') {
        await this.deps.refundPoints(refund);
      }
      return true;
    } catch (err) {
      log.warn('could not settle a VIP redemption', { status, error: err });
      return false;
    }
  }

  private async safeSay(message: string): Promise<void> {
    await this.deps
      .say(message, ['twitch'])
      .catch((err) => log.warn('chat send failed', { error: err }));
  }
}

export function pgVipStore(db: Database): VipStore {
  const { tempVips } = schema;
  return {
    async open() {
      const rows = await db
        .select()
        .from(tempVips)
        .where(inArray(tempVips.status, ['pending', 'active']))
        .orderBy(asc(tempVips.expiresAt));
      return rows as unknown as TempVip[];
    },
    async recent(limit) {
      const rows = await db
        .select()
        .from(tempVips)
        .where(inArray(tempVips.status, ['removed', 'revoked']))
        .orderBy(desc(tempVips.id))
        .limit(limit);
      return rows as unknown as TempVip[];
    },
    async insert(row) {
      const [created] = await db
        .insert(tempVips)
        .values({
          ...row,
          status: 'pending',
          refund: row.refund as unknown as Record<string, unknown> | null,
        })
        .returning();
      return created as unknown as TempVip;
    },
    async update(id, patch) {
      const { status, expiresAt, lastError } = patch;
      await db
        .update(tempVips)
        .set({
          status,
          expiresAt,
          lastError,
          ...(status === 'removed' || status === 'revoked' ? { endedAt: new Date() } : {}),
        })
        .where(eq(tempVips.id, id));
    },
  };
}
