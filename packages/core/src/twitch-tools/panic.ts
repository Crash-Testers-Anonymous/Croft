/**
 * Panic button (STREAM-26): alerts and TTS off, Shield Mode on, and a list of the accounts that
 * came in with the wave. Undo puts back what Croft changed. It can also trip by itself on a burst
 * of follows or of identical messages (both off until switched on).
 *
 * Banning an innocent viewer is the worst thing this can do, so an account is only listed when it
 * followed or posted the repeated message during the wave AND Croft knows nothing else about it.
 */
import { createHash } from 'node:crypto';
import { type Database, rememberViewers, type SeenViewer, schema } from '@streamtool/db';
import {
  createLogger,
  type OutboundCommand,
  type StreamEvent,
  type UserLevel,
} from '@streamtool/shared';
import { and, asc, desc, eq, gt, inArray, isNull, lt, or } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import { CHAT_PLATFORMS, createLock, type Say, ToolError } from './common.js';
import type { PanicSettings } from './settings.js';
import { type ChatSettings, TwitchError, type TwitchTools } from './twitch-api.js';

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
  /** The chat settings Croft changed, with the values it wrote. */
  set: Partial<ChatSettings>;
}

export interface Panic {
  id: number;
  reason: string;
  snapshot: Snapshot;
  warnings: string[];
  startedAt: Date;
  endedAt: Date | null;
}

/** follow: one new follower. burst: followed in a burst. flood: posted the repeated message. */
export type AccountReason = 'follow' | 'burst' | 'flood';
export type Removal = 'timeout' | 'ban';

export interface WaveAccount {
  platform: string;
  userId: string;
  username: string;
  reason: AccountReason;
}

export interface StoredAccount extends WaveAccount {
  id: number;
  removedAt: Date | null;
  /** What Croft did (or may have done, when Twitch did not answer): the only thing it may lift. */
  removal: Removal | null;
  /** Work the removal job still has to do. */
  pending: Removal | 'lift' | null;
  error: string | null;
}

export interface PanicStore {
  active(): Promise<Panic | null>;
  latest(): Promise<Panic | null>;
  insert(reason: string, snapshot: Snapshot): Promise<Panic>;
  update(id: number, patch: Partial<Panic>): Promise<void>;
  /** A listed account is listed once; stronger evidence replaces its reason. */
  addAccounts(panicId: number, accounts: WaveAccount[]): Promise<void>;
  accounts(panicId: number): Promise<StoredAccount[]>;
  updateAccount(id: number, patch: Partial<StoredAccount>): Promise<void>;
}

/** What Croft already knows about an account, from any time before the wave. */
export interface KnownStore {
  /** Remembers the first time an account was seen. privileged: sub, VIP, mod or supporter. */
  seen(viewer: SeenViewer, at: Date, privileged: boolean): Promise<void>;
  knownBefore(platform: string, userId: string, before: Date): Promise<boolean>;
}

/** A time window of strings; re-adding a member only moves its time. */
export interface WindowStore {
  add(key: string, member: string, at: number, keepMs: number): Promise<void>;
  since(key: string, at: number, until?: number): Promise<string[]>;
  clear(keys: string[]): Promise<void>;
}

export interface PanicDeps {
  store: PanicStore;
  window: WindowStore;
  known: KnownStore;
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
const RAIDS = 'raids';
/** Which message keys exist, so undo can clear them. */
const MESSAGE_KEYS = 'msg-keys';
const msgKey = (hash: string) => `msg:${hash}`;
const EXEMPT: UserLevel[] = ['subscriber', 'vip', 'moderator', 'broadcaster'];
const SUPPORT_EVENTS = new Set<StreamEvent['type']>([
  'subscribe',
  'subscribe.gift',
  'subscribe.milestone',
  'cheer',
  'superchat',
  'gift',
  'donation',
  'redeem',
]);
/** Platforms whose connector can ban. */
const CAN_BAN = new Set(['twitch', 'youtube']);
/** Longest lookback the settings allow, so changing the setting never finds the window cut off. */
const KEEP_MS = 30 * 60_000;
/** Events of the same moment may be handled slightly out of order. */
const ORDER_SLACK_MS = 1000;
/** Twitch's longest timeout, and YouTube's longest temporary ban. */
const TWITCH_TIMEOUT_SECONDS = 14 * 86_400;
const YOUTUBE_TIMEOUT_SECONDS = 86_400;
const STRENGTH: Record<AccountReason, number> = { follow: 0, burst: 1, flood: 2 };

/**
 * Flood bots vary case, spacing, punctuation and tack on numbers or emotes; compare without any of
 * it. `emoteOffsets` is Twitch's (code point ranges); YouTube and Kick write emotes into the text.
 */
export function normalizeMessage(text: string, emoteOffsets?: unknown): string {
  const chars = [...text];
  if (emoteOffsets && typeof emoteOffsets === 'object') {
    for (const range of Object.values(emoteOffsets).flat()) {
      const [from, to] = String(range).split('-').map(Number);
      for (let i = from; i <= to; i++) chars[i] = ' ';
    }
  }
  return chars
    .join('')
    .replace(/\[emote:\d+:[^\]]*\]|:[\w-]+:/g, ' ')
    .toLowerCase()
    .normalize('NFKC')
    .replace(/[^\p{L}]/gu, '');
}

export interface RemovalJob {
  running: boolean;
  lifting: boolean;
  total: number;
  done: number;
  failed: number;
}

const messageOf = (err: unknown) => (err instanceof Error ? err.message : 'failed');

/** Settings that go together: both are restored, or neither. */
const CHAT_GROUPS: (keyof ChatSettings)[][] = [
  ['emoteOnly'],
  ['followerOnly', 'followerOnlyMinutes'],
  ['subscriberOnly'],
  ['slow', 'slowSeconds'],
];

function wantedChat(settings: PanicSettings): Partial<ChatSettings> {
  return {
    ...(settings.followerOnlyMinutes === null
      ? {}
      : { followerOnly: true, followerOnlyMinutes: settings.followerOnlyMinutes }),
    ...(settings.slowSeconds === null ? {} : { slow: true, slowSeconds: settings.slowSeconds }),
    ...(settings.emoteOnly ? { emoteOnly: true } : {}),
    ...(settings.subscriberOnly ? { subscriberOnly: true } : {}),
  };
}

/** Only what differs from before counts as changed by Croft. */
function changes(before: ChatSettings, wanted: Partial<ChatSettings>): Partial<ChatSettings> {
  return Object.fromEntries(
    Object.entries(wanted).filter(([key, value]) => before[key as keyof ChatSettings] !== value),
  );
}

export class PanicService {
  private readonly lock = createLock();
  private readonly now: () => number;
  /** undefined until first read; kept so the chat hot path does not ask Postgres. */
  private activeId: number | null | undefined;
  private activeSince: number | null = null;
  private readonly knownCache = new Set<string>();
  private readonly recorded = new Set<string>();
  private job: RemovalJob = { running: false, lifting: false, total: 0, done: 0, failed: 0 };
  private working: Promise<void> = Promise.resolve();

  constructor(private readonly deps: PanicDeps) {
    this.now = deps.now ?? Date.now;
  }

  async state() {
    const panic = await this.deps.store.latest();
    return {
      active: Boolean(panic && !panic.endedAt),
      panic,
      accounts: panic ? await this.deps.store.accounts(panic.id) : [],
      job: { ...this.job },
    };
  }

  /** Every event goes through here. `begin` is called right before panic mode starts: looking at an
   * event twice is harmless, starting twice is not. */
  async observe(event: StreamEvent, begin = () => {}): Promise<void> {
    const data = event.data as {
      text?: unknown;
      message?: unknown;
      rawText?: unknown;
      userLevel?: UserLevel;
      bits?: unknown;
      emoteOffsets?: unknown;
    };
    // Counted by when it happened: an event that comes late belongs to its own moment, not to this one.
    const now = Date.parse(event.timestamp) || this.now();
    const until = now + ORDER_SLACK_MS;
    if (event.type === 'raid') {
      await this.deps.window.add(RAIDS, event.id, now, KEEP_MS);
      return;
    }
    const isFollow = event.type === 'follow';
    const isChat = event.type === 'chat.message' || event.type === 'chat.command';
    const isSupport = SUPPORT_EVENTS.has(event.type);
    if (!isFollow && !isChat && !isSupport) return;
    const userId = event.source.userId || event.source.username;
    if (!userId) return;

    const privileged =
      isSupport ||
      Number(data.bits) > 0 ||
      Boolean(data.userLevel && EXEMPT.includes(data.userLevel));
    const settings = await this.deps.settings();
    if (this.activeId === undefined) await this.loadActive();
    const cutoff = (this.activeSince ?? now) - settings.lookbackSeconds * 1000;
    const known = privileged || (await this.isKnown(event.platform, userId, cutoff));
    await this.remember(event, now, privileged);
    if (known) return;

    const account = (reason: AccountReason): WaveAccount => ({
      platform: event.platform,
      userId,
      username: event.source.username.slice(0, 100),
      reason,
    });
    const arrived: WaveAccount[] = [];
    let trip: string | null = null;
    // Right after an incoming raid many strangers arrive at once, and that is good news.
    const raided =
      (await this.deps.window.since(RAIDS, now - settings.raidGraceSeconds * 1000, until)).length >
      0;

    if (isFollow) {
      await this.deps.window.add(FOLLOWS, JSON.stringify(account('burst')), now, KEEP_MS);
      const recent = await this.deps.window.since(
        FOLLOWS,
        now - settings.followWindowSeconds * 1000,
        until,
      );
      if (!raided && recent.length >= settings.followThreshold) {
        arrived.push(...recent.map((r) => JSON.parse(r) as WaveAccount));
        if (settings.autoFollows) {
          trip = `${recent.length} follows in ${settings.followWindowSeconds} seconds`;
        }
      } else {
        arrived.push(account('follow'));
      }
    } else if (isChat) {
      const text = normalizeMessage(
        String(data.text ?? data.message ?? data.rawText ?? ''),
        data.emoteOffsets,
      );
      if (text.length >= settings.messageMinLength) {
        const key = msgKey(createHash('sha1').update(text).digest('hex').slice(0, 16));
        const windowMs = settings.messageWindowSeconds * 1000;
        await this.deps.window.add(key, JSON.stringify(account('flood')), now, windowMs);
        await this.deps.window.add(MESSAGE_KEYS, key, now, KEEP_MS);
        const senders = await this.deps.window.since(key, now - windowMs, until);
        if (senders.length >= settings.messageThreshold) {
          if (settings.autoMessages && !raided) {
            trip = `the same message from ${senders.length} accounts`;
          }
          arrived.push(...senders.map((s) => JSON.parse(s) as WaveAccount));
        }
      }
    }

    for (const a of arrived) {
      await this.deps.window.add(ARRIVALS, JSON.stringify(a), now, KEEP_MS);
    }
    if (this.activeId != null) {
      if (arrived.length) await this.deps.store.addAccounts(this.activeId, arrived);
    } else if (trip) {
      begin();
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
      const snapshot: Snapshot = {
        alerts: (await this.deps.getVariable('alerts_enabled')) ?? null,
        tts: (await this.deps.getVariable('tts_paused')) ?? null,
        shield: null,
        shieldSet: false,
        chat: null,
        set: {},
      };
      // Saved before anything changes, so a crash half way can still be undone.
      const panic = await this.deps.store.insert(reason.slice(0, 250), snapshot);
      this.activeId = panic.id;
      this.activeSince = panic.startedAt.getTime();

      // Our own noise first: Twitch may be slow.
      await this.setAlertsAndTts(false, true);

      const shieldScope = await this.deps.hasScope('moderator:manage:shield_mode');
      const chatScope = await this.deps.hasScope('moderator:manage:chat_settings');
      snapshot.shield = await this.attempt(warnings, 'read Shield Mode', () =>
        this.deps.twitch.getShield(),
      );
      snapshot.chat = await this.attempt(warnings, 'read the chat settings', () =>
        this.deps.twitch.getChatSettings(),
      );
      snapshot.shieldSet = shieldScope && snapshot.shield !== true;
      const wanted = wantedChat(settings);
      if (Object.keys(wanted).length) {
        if (chatScope && snapshot.chat) snapshot.set = changes(snapshot.chat, wanted);
        else warnings.push('Chat settings were not changed: they could not be saved first.');
      }
      await this.deps.store.update(panic.id, { snapshot });

      if (!shieldScope) {
        warnings.push('Shield Mode was not switched on: reconnect Twitch to grant it.');
      } else {
        try {
          await this.deps.twitch.setShield(true);
        } catch (err) {
          const active = await this.deps.twitch.getShield().catch(() => null);
          if (active !== true) {
            warnings.push(`Could not switch Shield Mode on: ${messageOf(err)}`);
          }
          // Still unknown: undo reads it again before touching it.
          if (active === false) snapshot.shieldSet = false;
        }
      }
      if (Object.keys(snapshot.set).length) {
        await this.attempt(warnings, 'change the chat settings', () =>
          this.deps.twitch.setChatSettings({ ...(snapshot.chat as ChatSettings), ...snapshot.set }),
        );
      }
      await this.deps.store.update(panic.id, { snapshot, warnings });

      const since = this.now() - settings.lookbackSeconds * 1000;
      const arrivals = (await this.deps.window.since(ARRIVALS, since))
        .map((a) => JSON.parse(a) as WaveAccount)
        .sort((a, b) => STRENGTH[b.reason] - STRENGTH[a.reason]);
      const listed: WaveAccount[] = [];
      for (const a of arrivals) {
        const cutoff = new Date(this.activeSince - settings.lookbackSeconds * 1000);
        if (!(await this.deps.known.knownBefore(a.platform, a.userId, cutoff))) listed.push(a);
      }
      await this.deps.store.addAccounts(panic.id, listed);
      if (settings.chatMessage) await this.safeSay(settings.chatMessage);
      log.warn('panic mode on', { reason, warnings: warnings.length });
      return { ...panic, snapshot, warnings };
    });
  }

  /**
   * Puts back what Croft changed and nobody has changed since. If Twitch cannot be reached the
   * panic stays open for another try; `force` closes it anyway.
   */
  undo(force = false): Promise<{ ok: boolean; warnings: string[] }> {
    return this.lock(async () => {
      const panic = await this.deps.store.active();
      if (!panic) throw new ToolError('Panic mode is not on.');
      const s = panic.snapshot;
      const warnings: string[] = [];
      const notes: string[] = [];

      const [alerts, tts] = [
        await this.deps.getVariable('alerts_enabled'),
        await this.deps.getVariable('tts_paused'),
      ];
      await this.setAlertsAndTts(
        s.alerts !== false && alerts === false ? s.alerts : (alerts ?? null),
        s.tts !== true && tts === true ? s.tts : (tts ?? null),
      );
      if (s.shieldSet) await this.restoreShield(s.shield, warnings, notes);
      if (s.chat && Object.keys(s.set).length) await this.restoreChat(s.chat, s.set, warnings);

      if (warnings.length && !force) {
        await this.deps.store.update(panic.id, { warnings });
        return { ok: false, warnings };
      }
      const all = [...warnings, ...notes];
      await this.deps.store.update(panic.id, { endedAt: new Date(this.now()), warnings: all });
      this.activeId = null;
      this.activeSince = null;
      // Otherwise the follows and messages that tripped it would trip it again at once.
      const messages = await this.deps.window.since(MESSAGE_KEYS, 0);
      await this.deps.window.clear([FOLLOWS, MESSAGE_KEYS, ...messages]);
      log.info('panic mode off', { forced: force });
      return { ok: true, warnings: all };
    });
  }

  private async restoreShield(before: boolean | null, warnings: string[], notes: string[]) {
    const active = await this.attempt(warnings, 'read Shield Mode', () =>
      this.deps.twitch.getShield(),
    );
    if (active !== true) return;
    if (before === null) {
      notes.push(
        'Shield Mode was left on: Croft could not tell whether it was on before. Switch it off on Twitch if it was not.',
      );
      return;
    }
    try {
      await this.deps.twitch.setShield(false);
    } catch (err) {
      if ((await this.deps.twitch.getShield().catch(() => null)) !== false) {
        warnings.push(`Could not switch Shield Mode off: ${messageOf(err)}`);
      }
    }
  }

  private async restoreChat(
    before: ChatSettings,
    set: Partial<ChatSettings>,
    warnings: string[],
  ): Promise<void> {
    await this.attempt(warnings, 'restore the chat settings', async () => {
      const current = await this.deps.twitch.getChatSettings();
      const next: ChatSettings = { ...current };
      let changed = false;
      for (const group of CHAT_GROUPS) {
        const ours = group.filter((key) => key in set);
        if (!ours.length || ours.some((key) => current[key] !== set[key])) continue;
        Object.assign(next, Object.fromEntries(group.map((key) => [key, before[key]])));
        changed = true;
      }
      if (changed) await this.deps.twitch.setChatSettings(next);
    });
  }

  /** Times out (or bans) exactly the given accounts of the latest panic, in the background. */
  remove(ids: number[], action: Removal = 'timeout'): Promise<{ queued: number }> {
    const wanted = new Set(ids);
    return this.queue(action, (a) => wanted.has(a.id) && !a.removedAt);
  }

  /** Lifts what Croft itself did to accounts of the latest panic. */
  lift(): Promise<{ queued: number }> {
    return this.queue('lift', (a) => a.removal !== null);
  }

  /** Call once at boot: finishes a removal a restart interrupted. */
  async resume(): Promise<void> {
    const panic = await this.deps.store.latest();
    if (!panic || this.job.running) return;
    const rows = (await this.deps.store.accounts(panic.id)).filter((a) => a.pending);
    if (rows.length) this.run(panic, rows);
  }

  /** Resolves when no removal is running. */
  idle(): Promise<void> {
    return this.working;
  }

  private async queue(
    what: Removal | 'lift',
    pick: (account: StoredAccount) => boolean,
  ): Promise<{ queued: number }> {
    // Claimed before the first await, so two clicks cannot both start.
    if (this.job.running) throw new ToolError('Removals are already running.');
    this.job.running = true;
    try {
      const panic = await this.deps.store.latest();
      const rows = panic ? (await this.deps.store.accounts(panic.id)).filter(pick) : [];
      for (const row of rows) {
        row.pending = what;
        await this.deps.store.updateAccount(row.id, { pending: what, error: null });
      }
      if (panic && rows.length) this.run(panic, rows);
      else this.job.running = false;
      return { queued: rows.length };
    } catch (err) {
      this.job.running = false;
      throw err;
    }
  }

  private run(panic: Panic, rows: StoredAccount[]): void {
    this.job = {
      running: true,
      lifting: rows[0].pending === 'lift',
      total: rows.length,
      done: 0,
      failed: 0,
    };
    this.working = (async () => {
      const { lookbackSeconds } = await this.deps.settings();
      const cutoff = new Date(panic.startedAt.getTime() - lookbackSeconds * 1000);
      for (const row of rows) {
        const patch =
          row.pending === 'lift'
            ? await this.liftOne(row)
            : await this.removeOne(row, row.pending as Removal, cutoff);
        await this.deps.store.updateAccount(row.id, { ...patch, pending: null });
        this.job.done++;
        if (patch.error) this.job.failed++;
      }
    })()
      .catch((err) => log.error('removal job failed', { error: err }))
      .finally(() => {
        this.job.running = false;
      });
  }

  private async removeOne(
    row: StoredAccount,
    action: Removal,
    cutoff: Date,
  ): Promise<Partial<StoredAccount>> {
    if (!CAN_BAN.has(row.platform)) {
      return {
        error: `Croft cannot remove accounts on ${row.platform}; do it in the platform's own tools.`,
      };
    }
    const done = { removal: action, removedAt: new Date(this.now()), error: null };
    try {
      if (await this.deps.known.knownBefore(row.platform, row.userId, cutoff)) {
        return { error: 'Left alone: Croft knows this account after all.' };
      }
      if (row.platform === 'youtube') {
        await this.deps.command({
          target: 'youtube',
          type: action === 'ban' ? 'mod.ban' : 'mod.timeout',
          payload: {
            userId: row.userId,
            username: row.username,
            ...(action === 'ban' ? {} : { durationSeconds: YOUTUBE_TIMEOUT_SECONDS }),
          },
        });
      } else {
        await this.deps.twitch.ban(
          row.userId,
          'Removed after a panic (Croft)',
          action === 'ban' ? undefined : TWITCH_TIMEOUT_SECONDS,
        );
      }
      return done;
    } catch (err) {
      // Gone either way. Only ours to lift if an earlier, unanswered try of ours may have done it.
      if (/already (banned|timed)/i.test(messageOf(err))) return { ...done, removal: row.removal };
      if (err instanceof TwitchError && !err.answered) {
        return { removal: action, error: 'Twitch did not answer. Press again to check.' };
      }
      return { error: messageOf(err) };
    }
  }

  private async liftOne(row: StoredAccount): Promise<Partial<StoredAccount>> {
    const lifted = { removal: null, removedAt: null, error: null };
    try {
      if (row.platform === 'youtube') {
        if (row.removal === 'ban') {
          return { error: 'Lift permanent YouTube bans in YouTube Studio.' };
        }
        await this.deps.command({
          target: 'youtube',
          type: 'mod.unban',
          payload: { userId: row.userId },
        });
      } else {
        await this.deps.twitch.unban(row.userId);
      }
      return lifted;
    } catch (err) {
      if (/not banned/i.test(messageOf(err))) return lifted;
      return { error: `Could not lift: ${messageOf(err)}` };
    }
  }

  private async loadActive(): Promise<void> {
    const panic = await this.deps.store.active();
    this.activeId = panic?.id ?? null;
    this.activeSince = panic?.startedAt.getTime() ?? null;
  }

  /** Once known, always known, so only strangers are looked up again. */
  private async isKnown(platform: string, userId: string, cutoff: number): Promise<boolean> {
    const who = `${platform}:${userId}`;
    if (this.knownCache.has(who)) return true;
    const known = await this.deps.known.knownBefore(platform, userId, new Date(cutoff));
    if (known) this.knownCache.add(who);
    return known;
  }

  private async remember({ platform, source }: StreamEvent, at: number, privileged: boolean) {
    const key = `${platform}:${source.userId || source.username}:${privileged}`;
    if (this.recorded.has(key)) return;
    await this.deps.known.seen({ platform, ...source }, new Date(at), privileged);
    this.recorded.add(key);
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
      warnings.push(`Could not ${what}: ${messageOf(err)}`);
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
        .zadd(full(key), 'GT', at, member)
        .zremrangebyscore(full(key), 0, at - keepMs)
        .pexpire(full(key), keepMs)
        .exec();
    },
    since: (key, at, until) => redis.zrangebyscore(full(key), at, until ?? '+inf'),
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
      for (const a of accounts) {
        const weaker = Object.entries(STRENGTH)
          .filter(([, strength]) => strength < STRENGTH[a.reason])
          .map(([reason]) => reason);
        const insert = db.insert(panicAccounts).values({ ...a, panicId });
        if (!weaker.length) await insert.onConflictDoNothing();
        else {
          await insert.onConflictDoUpdate({
            target: [panicAccounts.panicId, panicAccounts.platform, panicAccounts.userId],
            set: { reason: a.reason },
            setWhere: inArray(panicAccounts.reason, weaker),
          });
        }
      }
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
      const { removedAt, removal, pending, error } = patch;
      await db
        .update(panicAccounts)
        .set({ removedAt, removal, pending, error })
        .where(eq(panicAccounts.id, id));
    },
  };
}

/** Events that mean someone paid or was rewarded: never a stranger, however recent. */
const SUPPORT_TYPES = [...SUPPORT_EVENTS];

export function pgKnownStore(db: Database): KnownStore {
  const { seenViewers, chatMessages, events, loyaltyPoints, activeViewers, tempVips } = schema;
  const found = async (query: PromiseLike<unknown[]>) => (await query).length > 0;
  return {
    seen: (viewer, at, privileged) => rememberViewers(db, [viewer], { at, privileged }),
    async knownBefore(platform, userId, before) {
      const checks = [
        () =>
          db
            .select({ x: seenViewers.userId })
            .from(seenViewers)
            .where(
              and(
                eq(seenViewers.platform, platform),
                eq(seenViewers.userId, userId),
                or(lt(seenViewers.firstSeenAt, before), eq(seenViewers.privileged, true)),
              ),
            )
            .limit(1),
        () =>
          db
            .select({ x: loyaltyPoints.userId })
            .from(loyaltyPoints)
            .where(
              and(
                eq(loyaltyPoints.platform, platform),
                eq(loyaltyPoints.userId, userId),
                gt(loyaltyPoints.balance, 0),
              ),
            )
            .limit(1),
        () =>
          db
            .select({ x: activeViewers.userId })
            .from(activeViewers)
            .where(
              and(
                eq(activeViewers.platform, platform),
                eq(activeViewers.userId, userId),
                lt(activeViewers.joinedAt, before),
              ),
            )
            .limit(1),
        () =>
          db
            .select({ x: chatMessages.id })
            .from(chatMessages)
            .where(
              and(
                eq(chatMessages.platform, platform),
                eq(chatMessages.userId, userId),
                lt(chatMessages.timestamp, before),
              ),
            )
            .limit(1),
        () =>
          db
            .select({ x: events.id })
            .from(events)
            .where(
              and(
                eq(events.platform, platform),
                eq(events.sourceUserId, userId),
                or(lt(events.createdAt, before), inArray(events.type, SUPPORT_TYPES)),
              ),
            )
            .limit(1),
        () =>
          db.select({ x: tempVips.id }).from(tempVips).where(eq(tempVips.userId, userId)).limit(1),
      ];
      for (const check of checks) if (await found(check())) return true;
      return false;
    },
  };
}
