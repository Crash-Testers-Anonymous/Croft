/**
 * Panic button (STREAM-26): Shield Mode on, alerts and TTS off, and a list of the accounts that
 * came in with the wave. Undo puts back exactly what was there before. It can also trip by itself
 * on a burst of follows or of identical messages (both off until switched on).
 */
import { createHash } from 'node:crypto';
import { type Database, schema } from '@streamtool/db';
import {
  createLogger,
  type OutboundCommand,
  type StreamEvent,
  type UserLevel,
} from '@streamtool/shared';
import { and, asc, desc, eq, isNull } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import { CHAT_PLATFORMS, createLock, type Say, ToolError } from './common.js';
import type { PanicSettings } from './settings.js';
import type { ChatSettings, TwitchTools } from './twitch-api.js';

const log = createLogger('core').child({ module: 'panic' });

export interface Snapshot {
  /** The variables as they were; null when never set. */
  alerts: unknown;
  tts: unknown;
  /** Shield Mode before, or null when it could not be read. */
  shield: boolean | null;
  /** Whether we went on to switch Shield Mode on. */
  shieldSet: boolean;
  /** Chat settings before, or null when they could not be read. */
  chat: ChatSettings | null;
  /** Whether undo has to write the chat settings back. */
  chatSet: boolean;
}

export interface Panic {
  id: number;
  reason: string;
  snapshot: Snapshot;
  warnings: string[];
  startedAt: Date;
  endedAt: Date | null;
}

export type AccountReason = 'follow' | 'chat' | 'flood';

export interface WaveAccount {
  platform: string;
  userId: string;
  username: string;
  reason: AccountReason;
}

export interface StoredAccount extends WaveAccount {
  id: number;
  removedAt: Date | null;
  error: string | null;
}

export interface PanicStore {
  active(): Promise<Panic | null>;
  latest(): Promise<Panic | null>;
  insert(reason: string, snapshot: Snapshot): Promise<Panic>;
  update(id: number, patch: Partial<Panic>): Promise<void>;
  /** Already listed accounts are ignored. */
  addAccounts(panicId: number, accounts: WaveAccount[]): Promise<void>;
  accounts(panicId: number): Promise<StoredAccount[]>;
  updateAccount(id: number, patch: Partial<StoredAccount>): Promise<void>;
}

/** A time window of strings; re-adding a member only moves its time. */
export interface WindowStore {
  add(key: string, member: string, at: number, keepMs: number): Promise<void>;
  since(key: string, at: number): Promise<string[]>;
  clear(keys: string[]): Promise<void>;
}

export interface PanicDeps {
  store: PanicStore;
  window: WindowStore;
  settings: () => Promise<PanicSettings>;
  twitch: TwitchTools;
  say: Say;
  command: (command: OutboundCommand) => Promise<unknown>;
  getVariable: (key: string) => Promise<unknown>;
  setVariable: (key: string, value: unknown) => Promise<unknown>;
  hasScope: (scope: string) => Promise<boolean>;
  now?: () => number;
}

const ARRIVALS = 'arrivals';
const FOLLOWS = 'follows';
const msgKey = (hash: string) => `msg:${hash}`;
const EXEMPT: UserLevel[] = ['subscriber', 'vip', 'moderator', 'broadcaster'];
/** Platforms whose connector can ban. */
const CAN_BAN = new Set(['twitch', 'youtube']);
/** Longest lookback the settings allow, so changing the setting never finds the window cut off. */
const KEEP_MS = 30 * 60_000;

/** Flood bots vary case, spacing, punctuation and tack on numbers; compare without any of it. */
export function normalizeMessage(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFKC')
    .replace(/[^\p{L}]/gu, '');
}

export class PanicService {
  private readonly lock = createLock();
  private readonly now: () => number;
  /** undefined until first read; kept so the chat hot path does not ask Postgres. */
  private activeId: number | null | undefined;

  constructor(private readonly deps: PanicDeps) {
    this.now = deps.now ?? Date.now;
  }

  async state() {
    const panic = await this.deps.store.latest();
    return {
      active: Boolean(panic && !panic.endedAt),
      panic,
      accounts: panic ? await this.deps.store.accounts(panic.id) : [],
    };
  }

  /** Every follow and chat message goes through here. */
  async observe(event: StreamEvent): Promise<void> {
    const data = event.data as {
      text?: unknown;
      message?: unknown;
      rawText?: unknown;
      userLevel?: UserLevel;
      isFirstTimeChatter?: unknown;
    };
    const isFollow = event.type === 'follow';
    const isChat = event.type === 'chat.message' || event.type === 'chat.command';
    if (!isFollow && !isChat) return;
    if (data.userLevel && EXEMPT.includes(data.userLevel)) return;

    const settings = await this.deps.settings();
    const now = this.now();
    const userId = event.source.userId || event.source.username;
    if (!userId) return;
    const account = (reason: AccountReason): WaveAccount => ({
      platform: event.platform,
      userId,
      username: event.source.username.slice(0, 100),
      reason,
    });
    const who = `${event.platform}:${userId}`;
    const arrived: WaveAccount[] = [];
    let trip: string | null = null;

    if (isFollow) {
      arrived.push(account('follow'));
      await this.deps.window.add(FOLLOWS, who, now, KEEP_MS);
      if (settings.autoFollows) {
        const count = (
          await this.deps.window.since(FOLLOWS, now - settings.followWindowSeconds * 1000)
        ).length;
        if (count >= settings.followThreshold) {
          trip = `${count} follows in ${settings.followWindowSeconds} seconds`;
        }
      }
    } else {
      // Only newcomers: a regular who happens to chat during a raid is not part of it.
      if (data.isFirstTimeChatter === true) arrived.push(account('chat'));
      const text = normalizeMessage(String(data.text ?? data.message ?? data.rawText ?? ''));
      if (text.length >= settings.messageMinLength) {
        const key = msgKey(createHash('sha1').update(text).digest('hex').slice(0, 16));
        const windowMs = settings.messageWindowSeconds * 1000;
        const member = JSON.stringify(account('flood'));
        await this.deps.window.add(key, member, now, windowMs);
        const senders = await this.deps.window.since(key, now - windowMs);
        if (senders.length >= settings.messageThreshold) {
          if (settings.autoMessages) {
            trip = `the same message from ${senders.length} accounts`;
          }
          arrived.push(...senders.map((s) => JSON.parse(s) as WaveAccount));
        }
      }
    }

    for (const a of arrived) {
      await this.deps.window.add(ARRIVALS, JSON.stringify(a), now, KEEP_MS);
    }

    if (this.activeId === undefined) this.activeId = (await this.deps.store.active())?.id ?? null;
    if (this.activeId !== null) {
      if (arrived.length) await this.deps.store.addAccounts(this.activeId, arrived);
    } else if (trip) {
      await this.activate(`Automatic: ${trip}`);
    }
  }

  /** Does nothing when already on, so the snapshot of "before" is never overwritten. */
  activate(reason: string): Promise<Panic> {
    return this.lock(async () => {
      const current = await this.deps.store.active();
      if (current) return current;
      const settings = await this.deps.settings();
      const warnings: string[] = [];
      const shieldScope = await this.deps.hasScope('moderator:manage:shield_mode');
      const chatScope = await this.deps.hasScope('moderator:manage:chat_settings');
      const wanted: Partial<ChatSettings> = {
        ...(settings.followerOnlyMinutes === null
          ? {}
          : { followerOnly: true, followerOnlyMinutes: settings.followerOnlyMinutes }),
        ...(settings.slowSeconds === null ? {} : { slow: true, slowSeconds: settings.slowSeconds }),
        ...(settings.emoteOnly ? { emoteOnly: true } : {}),
        ...(settings.subscriberOnly ? { subscriberOnly: true } : {}),
      };

      const snapshot: Snapshot = {
        alerts: (await this.deps.getVariable('alerts_enabled')) ?? null,
        tts: (await this.deps.getVariable('tts_paused')) ?? null,
        shield: await this.attempt(warnings, 'read Shield Mode', () =>
          this.deps.twitch.getShield(),
        ),
        shieldSet: shieldScope,
        chat: await this.attempt(warnings, 'read the chat settings', () =>
          this.deps.twitch.getChatSettings(),
        ),
        chatSet: false,
      };
      // Shield Mode may tighten chat by itself, so chat is written back whenever it can be.
      snapshot.chatSet = chatScope && snapshot.chat !== null;
      // Saved before anything changes, so a crash half way can still be undone.
      const panic = await this.deps.store.insert(reason.slice(0, 250), snapshot);
      this.activeId = panic.id;

      await this.setAlertsAndTts(false, true);

      if (!shieldScope) {
        warnings.push('Shield Mode was not switched on: reconnect Twitch to grant it.');
      } else if (
        (await this.attempt(warnings, 'switch Shield Mode on', async () => {
          await this.deps.twitch.setShield(true);
          return true;
        })) === null
      ) {
        snapshot.shieldSet = false;
      }

      if (Object.keys(wanted).length) {
        if (!snapshot.chatSet) {
          warnings.push('Chat settings were not changed: they could not be saved first.');
        } else {
          await this.attempt(warnings, 'change the chat settings', () =>
            this.deps.twitch.setChatSettings({ ...(snapshot.chat as ChatSettings), ...wanted }),
          );
        }
      }
      await this.deps.store.update(panic.id, { snapshot, warnings });

      const since = this.now() - settings.lookbackSeconds * 1000;
      const arrivals = await this.deps.window.since(ARRIVALS, since);
      await this.deps.store.addAccounts(
        panic.id,
        arrivals.map((a) => JSON.parse(a) as WaveAccount),
      );
      if (settings.chatMessage) await this.safeSay(settings.chatMessage);
      log.warn('panic mode on', { reason, warnings: warnings.length });
      return { ...panic, snapshot, warnings };
    });
  }

  /**
   * One click back to how it was. If Twitch cannot be reached the panic stays open, keeping the
   * snapshot for another try; `force` closes it anyway.
   */
  undo(force = false): Promise<{ ok: boolean; warnings: string[] }> {
    return this.lock(async () => {
      const panic = await this.deps.store.active();
      if (!panic) throw new ToolError('Panic mode is not on.');
      const s = panic.snapshot;
      const warnings: string[] = [];

      await this.setAlertsAndTts(s.alerts, s.tts);
      if (s.shieldSet && s.shield !== true) {
        await this.attempt(warnings, 'switch Shield Mode off', () =>
          this.deps.twitch.setShield(false),
        );
      }
      if (s.chatSet && s.chat) {
        const chat = s.chat;
        await this.attempt(warnings, 'restore the chat settings', () =>
          this.deps.twitch.setChatSettings(chat),
        );
      }

      if (warnings.length && !force) {
        await this.deps.store.update(panic.id, { warnings });
        return { ok: false, warnings };
      }
      await this.deps.store.update(panic.id, { endedAt: new Date(this.now()), warnings });
      this.activeId = null;
      // Otherwise the follows that tripped it would trip it again at once.
      await this.deps.window.clear([FOLLOWS]);
      log.info('panic mode off', { forced: force });
      return { ok: true, warnings };
    });
  }

  /** Removes (bans) listed accounts of the latest panic; all of them when no ids are given. */
  async remove(ids?: number[]): Promise<{ removed: number; failed: number }> {
    const panic = await this.deps.store.latest();
    if (!panic) return { removed: 0, failed: 0 };
    const wanted = ids ? new Set(ids) : null;
    let removed = 0;
    let failed = 0;
    for (const account of await this.deps.store.accounts(panic.id)) {
      if (account.removedAt || (wanted && !wanted.has(account.id))) continue;
      let error: string | null = null;
      if (!CAN_BAN.has(account.platform)) {
        error = `Croft cannot remove accounts on ${account.platform}; do it in the platform's own tools.`;
      } else {
        try {
          if (account.platform === 'twitch') {
            await this.deps.twitch.ban(account.userId, 'Removed after a panic (Croft)');
          } else {
            await this.deps.command({
              target: account.platform,
              type: 'mod.ban',
              payload: { userId: account.userId },
            });
          }
        } catch (err) {
          error = err instanceof Error ? err.message : 'failed';
        }
      }
      if (error) failed++;
      else removed++;
      await this.deps.store.updateAccount(account.id, {
        error,
        removedAt: error ? null : new Date(this.now()),
      });
    }
    return { removed, failed };
  }

  private async setAlertsAndTts(alerts: unknown, tts: unknown): Promise<void> {
    await this.deps.setVariable('alerts_enabled', alerts);
    await this.deps.setVariable('tts_paused', tts);
    // The services also poll the variables; these make it immediate.
    await this.deps.command({
      target: 'overlays',
      type: 'alerts.gate',
      payload: { enabled: alerts !== false },
    });
    await this.deps.command({
      target: 'tts',
      type: 'tts.pause',
      payload: { paused: tts === true },
    });
  }

  /** Runs a Twitch call, turning a failure into a line the streamer can read. */
  private async attempt<T>(
    warnings: string[],
    what: string,
    call: () => Promise<T>,
  ): Promise<T | null> {
    try {
      return await call();
    } catch (err) {
      warnings.push(`Could not ${what}: ${err instanceof Error ? err.message : 'failed'}`);
      return null;
    }
  }

  private async safeSay(message: string): Promise<void> {
    await this.deps
      .say(message, CHAT_PLATFORMS)
      .catch((err) => log.warn('chat send failed', { error: err }));
  }
}

export function redisWindowStore(redis: Redis): WindowStore {
  const full = (key: string) => `streamtool:panic:${key}`;
  return {
    async add(key, member, at, keepMs) {
      await redis
        .multi()
        .zadd(full(key), at, member)
        .zremrangebyscore(full(key), 0, at - keepMs)
        .pexpire(full(key), keepMs)
        .exec();
    },
    since: (key, at) => redis.zrangebyscore(full(key), at, '+inf'),
    async clear(keys) {
      await redis.del(...keys.map(full));
    },
  };
}

export function pgPanicStore(db: Database): PanicStore {
  const { panics, panicAccounts } = schema;
  const asPanic = (row: typeof panics.$inferSelect | undefined) =>
    (row as unknown as Panic | undefined) ?? null;
  return {
    async active() {
      const [row] = await db.select().from(panics).where(isNull(panics.endedAt)).limit(1);
      return asPanic(row);
    },
    async latest() {
      const [row] = await db.select().from(panics).orderBy(desc(panics.id)).limit(1);
      return asPanic(row);
    },
    async insert(reason, snapshot) {
      const [row] = await db
        .insert(panics)
        .values({ reason, snapshot: snapshot as unknown as Record<string, unknown> })
        .returning();
      return row as unknown as Panic;
    },
    async update(id, patch) {
      const { id: _id, snapshot, ...rest } = patch;
      await db
        .update(panics)
        .set({
          ...rest,
          ...(snapshot ? { snapshot: snapshot as unknown as Record<string, unknown> } : {}),
        })
        .where(eq(panics.id, id));
    },
    async addAccounts(panicId, accounts) {
      if (!accounts.length) return;
      await db
        .insert(panicAccounts)
        .values(accounts.map((a) => ({ ...a, panicId })))
        .onConflictDoNothing();
    },
    async accounts(panicId) {
      const rows = await db
        .select()
        .from(panicAccounts)
        .where(eq(panicAccounts.panicId, panicId))
        .orderBy(asc(panicAccounts.id));
      return rows as unknown as StoredAccount[];
    },
    async updateAccount(id, patch) {
      await db
        .update(panicAccounts)
        .set({ removedAt: patch.removedAt, error: patch.error })
        .where(and(eq(panicAccounts.id, id)));
    },
  };
}
