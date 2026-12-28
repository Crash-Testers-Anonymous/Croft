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
import { type AnyColumn, asc, desc, eq, isNull, type SQL, sql } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import { Batcher } from '../batcher.js';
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

/** privileged: sub, VIP, mod or supporter. */
export type Sighting = SeenViewer & { at: Date; privileged: boolean };

/** What Croft already knows about an account, from any time before the wave. */
export interface KnownStore {
  /** Remembers the first time each account was seen. */
  seen(viewers: Sighting[]): Promise<void>;
  /** One answer per account, in the same order. */
  knownBefore(accounts: { platform: string; userId: string; before: Date }[]): Promise<boolean[]>;
}

/** A time window of strings; re-adding a member only moves its time. */
export interface WindowStore {
  add(key: string, members: string[], at: number, keepMs: number): Promise<void>;
  count(key: string, at: number, until: number): Promise<number>;
  /** Members with their time. */
  since(key: string, at: number, until?: number): Promise<[string, number][]>;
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
const BY_STRENGTH: AccountReason[] = ['follow', 'burst', 'flood'];
/** Platforms whose connector can ban. */
const CAN_BAN = new Set(['twitch', 'youtube']);
/** Longest lookback the settings allow, so changing the setting never finds the window cut off. */
const KEEP_MS = 30 * 60_000;
/** Events of the same moment may be handled slightly out of order. */
const ORDER_SLACK_MS = 1000;
/** Twitch's longest timeout, and YouTube's longest temporary ban. */
const TWITCH_TIMEOUT_SECONDS = 14 * 86_400;
const YOUTUBE_TIMEOUT_SECONDS = 86_400;
/** A message window outlives its length by this, for a pass that comes late and for a retried event. */
const LATE_MS = 60_000;
/** Panic mode only starts by itself for a wave that is still going on: retried events come up to about a
 * minute late, but what waited for a stopped core is over. */
const STILL_GOING_MS = 2 * 60_000;
/** Between two looks at the database an account stays a stranger this long. */
const STRANGER_MS = 10_000;
/** Bounds for what waits in memory while the database is slow or away. */
const MAX_SIGHTINGS = 10_000;
const MAX_SUSPICIONS = 1000;
const MAX_STRANGERS = 20_000;
const WARN_EVERY_MS = 10_000;
const STRENGTH = Object.fromEntries(BY_STRENGTH.map((reason, i) => [reason, i])) as Record<
  AccountReason,
  number
>;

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

/** An account in a window, not yet checked: Croft may know it. */
interface Member {
  account: WaveAccount;
  at: number;
}

/** A window that looks like a wave, or a follow while panic mode is on. */
interface Suspicion {
  key: string;
  at: number;
  /** Who followed. */
  followers: Member[];
  /** Of the event that waits for the answer. */
  begin?: () => void;
}

const whoOf = (a: { platform: string; userId: string }) => `${a.platform}:${a.userId}`;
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
  /** Once known, always known. */
  private readonly knownCache = new Set<string>();
  /** Accounts Croft did not know at `cutoff`, for a short time. */
  private readonly strangers = new Map<string, { cutoff: number; until: number }>();
  /** What is on the list of the running panic, with the strength of the reason. */
  private readonly listed = new Map<string, number>();
  private readonly recorded = new Set<string>();
  private readonly sightings = new Batcher<Sighting>(
    (batch) => this.writeSightings([...batch.values()]),
    (old, added) => ({
      ...added,
      at: old.at < added.at ? old.at : added.at,
      privileged: old.privileged || added.privileged,
    }),
  );
  private readonly suspicions = new Batcher<Suspicion>(
    (batch) => this.lookInto(batch),
    (old, added) => ({
      key: old.key,
      at: Math.max(old.at, added.at),
      followers: [...old.followers, ...added.followers],
      begin: old.begin ?? added.begin,
    }),
  );
  private warnedAt = 0;
  /** The newest time in each wave that was too old to start panic mode, by window: one log line each. */
  private readonly tooOld = new Map<string, number>();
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

  /**
   * Every event goes through here, so a chat line only counts, in one trip to Valkey. Who is a
   * stranger is asked in Postgres for a whole window at once, and only when it looks like a wave.
   * The first event of such a look waits for the answer, and is retried when there is none; the
   * others are in the window already. `begin` is called right before panic mode starts: looking at an
   * event twice is harmless, starting twice is not.
   */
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
      await this.deps.window.add(RAIDS, [event.id], now, KEEP_MS);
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
    if (privileged) this.knownCache.add(whoOf({ platform: event.platform, userId }));
    if (privileged || isFollow) await this.remember(event, now, privileged);
    else if (this.sightings.size < MAX_SIGHTINGS) {
      // A plain chat line does not wait, and may be left out: the viewer's next one tries again.
      this.remember(event, now, false).catch(() => {});
    }
    if (this.knownCache.has(whoOf({ platform: event.platform, userId }))) return;

    const account = (reason: AccountReason): WaveAccount => ({
      platform: event.platform,
      userId,
      username: event.source.username.slice(0, 100),
      reason,
    });
    if (isFollow) {
      const [, , size] = await Promise.all([
        this.deps.window.add(FOLLOWS, [JSON.stringify(account('burst'))], now, KEEP_MS),
        this.deps.window.add(ARRIVALS, [JSON.stringify(account('follow'))], now, KEEP_MS),
        this.deps.window.count(FOLLOWS, now - settings.followWindowSeconds * 1000, until),
      ]);
      if (this.activeId == null && size < settings.followThreshold) return;
      await this.suspect(FOLLOWS, now, begin, [{ account: account('follow'), at: now }]);
      return;
    }
    const text = normalizeMessage(
      String(data.text ?? data.message ?? data.rawText ?? ''),
      data.emoteOffsets,
    );
    if (text.length < settings.messageMinLength) return;
    const key = msgKey(createHash('sha1').update(text).digest('hex').slice(0, 16));
    const windowMs = settings.messageWindowSeconds * 1000;
    const [, , size] = await Promise.all([
      this.deps.window.add(key, [JSON.stringify(account('flood'))], now, windowMs + LATE_MS),
      this.deps.window.add(MESSAGE_KEYS, [key], now, KEEP_MS),
      this.deps.window.count(key, now - windowMs, until),
    ]);
    if (size >= settings.messageThreshold) await this.suspect(key, now, begin);
  }

  private async suspect(
    key: string,
    at: number,
    begin: () => void,
    followers: Member[] = [],
  ): Promise<void> {
    if (this.suspicions.size >= MAX_SUSPICIONS) {
      if (Date.now() - this.warnedAt > WARN_EVERY_MS) {
        this.warnedAt = Date.now();
        log.warn('cannot keep up with looking for waves, skipping some lines');
      }
      return;
    }
    // Per second, so a late event is still judged by its own time.
    const id = `${key}@${Math.floor(at / 1000)}`;
    const { first, done } = this.suspicions.add(id, { key, at, followers, begin });
    if (first) await done;
  }

  /** One pass over everything that looked like a wave since the last one. */
  private async lookInto(batch: Map<string, Suspicion>): Promise<void> {
    const suspicions = [...batch.values()];
    let begun = false;
    try {
      await this.judge(suspicions, () => {
        begun = true;
        for (const { begin } of suspicions) begin?.();
      });
    } catch (err) {
      // The events behind these are done with, so the next pass takes them along.
      if (!begun) for (const [id, s] of batch) this.suspicions.keep(id, { ...s, begin: undefined });
      throw err;
    }
  }

  private async judge(suspicions: Suspicion[], begin: () => void): Promise<void> {
    const panicId = this.activeId;
    const settings = await this.deps.settings();
    const windowMs = (key: string) =>
      1000 * (key === FOLLOWS ? settings.followWindowSeconds : settings.messageWindowSeconds);
    const graceMs = settings.raidGraceSeconds * 1000;

    const times = new Map<string, number[]>();
    for (const { key, at } of suspicions) times.set(key, [...(times.get(key) ?? []), at]);
    const windows = new Map<string, Member[]>();
    const [raids] = await Promise.all([
      this.deps.window.since(RAIDS, Math.min(...suspicions.map((s) => s.at)) - graceMs),
      ...[...times].map(async ([key, at]) => {
        const from = Math.min(...at) - windowMs(key);
        const members = await this.deps.window.since(key, from, Math.max(...at) + ORDER_SLACK_MS);
        windows.set(
          key,
          members.map(([json, time]) => ({ account: JSON.parse(json) as WaveAccount, at: time })),
        );
      }),
    ]);
    const strangers = await this.findStrangers(
      [...[...windows.values()].flat(), ...suspicions.flatMap((s) => s.followers)],
      settings.lookbackSeconds * 1000,
    );
    const isStranger = (m: Member) => strangers.has(whoOf(m.account));

    const arrived: WaveAccount[] = [];
    let trip: string | null = null;
    const late: { key: string; wave: Member[] }[] = [];
    for (const { key, at, followers } of suspicions) {
      const within = (time: number, ms: number) => time >= at - ms && time <= at + ORDER_SLACK_MS;
      // Right after an incoming raid many strangers arrive at once, and that is good news.
      const raided = raids.some(([, time]) => within(time, graceMs));
      const wave = (windows.get(key) ?? []).filter(
        (m) => within(m.at, windowMs(key)) && isStranger(m),
      );
      const stillGoing = wave.some((m) => m.at >= this.now() - STILL_GOING_MS);
      let found: Member[] = [];
      if (key === FOLLOWS) {
        const burst = !raided && wave.length >= settings.followThreshold;
        found = burst ? wave : followers.filter(isStranger);
        if (burst && settings.autoFollows) {
          if (stillGoing) {
            trip ??= `${wave.length} follows in ${settings.followWindowSeconds} seconds`;
          } else late.push({ key, wave });
        }
      } else if (wave.length >= settings.messageThreshold) {
        found = wave;
        if (settings.autoMessages && !raided) {
          if (stillGoing) trip ??= `the same message from ${wave.length} accounts`;
          else late.push({ key, wave });
        }
      }
      if (!found.length) continue;
      const members = found.map((m) => JSON.stringify(m.account));
      await this.deps.window.add(ARRIVALS, members, at, KEEP_MS);
      arrived.push(...found.map((m) => m.account));
    }
    // Undone while this ran: what was read belongs to the panic that is over.
    if (panicId != null && this.activeId !== panicId) return;
    if (this.activeId != null) {
      await this.list(this.activeId, arrived);
    } else if (trip) {
      begin();
      await this.activate(`Automatic: ${trip}`);
    } else {
      for (const { key, wave } of late) this.logTooOld(key, wave, windowMs(key));
    }
  }

  /** So that the log tells "no wave" from "a wave, but too old". Every further event of a wave leads
   * here again: a window that touches the last one is the same wave. */
  private logTooOld(key: string, wave: Member[], windowMs: number): void {
    const newest = Math.max(...wave.map((m) => m.at));
    const before = this.tooOld.get(key);
    if (this.tooOld.size > 1000) this.tooOld.clear();
    this.tooOld.set(key, Math.max(newest, before ?? 0));
    if (before !== undefined && Math.abs(newest - before) <= windowMs) return;
    log.info('a wave did not start panic mode: it is too old', {
      kind: key === FOLLOWS ? 'follows' : 'the same message',
      accounts: wave.length,
      ageSeconds: Math.round((this.now() - newest) / 1000),
    });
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
      this.setActive(panic);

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
      const arrivals = (await this.deps.window.since(ARRIVALS, since)).map(([json, at]) => ({
        account: JSON.parse(json) as WaveAccount,
        at,
      }));
      // Asked again for everyone: this is the list a person bans from.
      const strangers = await this.findStrangers(arrivals, settings.lookbackSeconds * 1000, true);
      await this.list(
        panic.id,
        arrivals.map((a) => a.account).filter((a) => strangers.has(whoOf(a))),
      );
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
      try {
        // Otherwise the follows and messages that tripped it would trip it again at once.
        const messages = (await this.deps.window.since(MESSAGE_KEYS, 0)).map(([key]) => key);
        await this.deps.window.clear([FOLLOWS, MESSAGE_KEYS, ...messages]);
      } finally {
        this.setActive(null);
      }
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
      const { platform, userId } = row;
      const [known] = await this.deps.known.knownBefore([{ platform, userId, before: cutoff }]);
      if (known) {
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
    this.setActive(await this.deps.store.active());
  }

  private setActive(panic: Panic | null): void {
    if (this.activeId === (panic?.id ?? null)) return;
    this.activeId = panic?.id ?? null;
    this.activeSince = panic?.startedAt.getTime() ?? null;
    this.listed.clear();
  }

  private async list(panicId: number, accounts: WaveAccount[]): Promise<void> {
    const isNew = (a: WaveAccount) => STRENGTH[a.reason] > (this.listed.get(whoOf(a)) ?? -1);
    const added = accounts.filter(isNew);
    if (!added.length) return;
    await this.deps.store.addAccounts(panicId, added);
    if (this.activeId !== panicId) return;
    for (const a of added) if (isNew(a)) this.listed.set(whoOf(a), STRENGTH[a.reason]);
  }

  /** Those Croft did not know before the wave, as `platform:userId`. One query for all of them. */
  private async findStrangers(
    members: Member[],
    lookbackMs: number,
    askAgain = false,
  ): Promise<Set<string>> {
    const found = new Set<string>();
    const ask = new Map<string, { platform: string; userId: string; before: Date }>();
    for (const { account, at } of members) {
      const who = whoOf(account);
      if (this.knownCache.has(who)) continue;
      const cutoff = (this.activeSince ?? at) - lookbackMs;
      const earlier = this.strangers.get(who);
      const stillValid =
        earlier && earlier.until > this.now() && cutoff <= earlier.cutoff + STRANGER_MS;
      if (stillValid && !askAgain) {
        found.add(who);
        continue;
      }
      // Seen at several moments: the latest cutoff knows the most.
      const other = ask.get(who);
      if (other && other.before.getTime() >= cutoff) continue;
      const { platform, userId } = account;
      ask.set(who, { platform, userId, before: new Date(cutoff) });
    }
    if (!ask.size) return found;
    const known = await this.deps.known.knownBefore([...ask.values()]);
    if (this.strangers.size > MAX_STRANGERS) this.strangers.clear();
    for (const [i, [who, { before }]] of [...ask].entries()) {
      if (known[i]) {
        this.knownCache.add(who);
        this.strangers.delete(who);
        found.delete(who);
      } else if (!this.knownCache.has(who)) {
        // It may have subscribed while the database was looking; then it is no stranger.
        found.add(who);
        this.strangers.set(who, { cutoff: before.getTime(), until: this.now() + STRANGER_MS });
      }
    }
    return found;
  }

  /** Resolves when it is written, together with whoever else came by. */
  private remember(
    { platform, source }: StreamEvent,
    at: number,
    privileged: boolean,
  ): Promise<void> {
    const who = whoOf({ platform, userId: source.userId || source.username });
    if (this.recorded.has(`${who}:${privileged}`)) return Promise.resolve();
    this.recorded.add(`${who}:${privileged}`);
    return this.sightings.add(who, { platform, ...source, at: new Date(at), privileged }).done;
  }

  private async writeSightings(batch: Sighting[]): Promise<void> {
    try {
      await this.deps.known.seen(batch);
    } catch (err) {
      for (const { platform, userId, username } of batch) {
        const who = whoOf({ platform, userId: userId || username });
        this.recorded.delete(`${who}:true`);
        this.recorded.delete(`${who}:false`);
      }
      log.warn('viewers not remembered, trying again with their next event', { error: err });
      throw err;
    }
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

/** Per statement, well under Postgres's limit of 65,535 parameters. */
const ROWS = 1000;

function* inRows<T>(items: T[]): Generator<T[]> {
  for (let i = 0; i < items.length; i += ROWS) yield items.slice(i, i + ROWS);
}

export function redisWindowStore(redis: Redis): WindowStore {
  const full = (key: string) => `streamtool:panic:${key}`;
  return {
    async add(key, members, at, keepMs) {
      const multi = redis.multi();
      for (const some of inRows(members)) {
        multi.zadd(full(key), 'GT', ...some.flatMap((m) => [at, m]));
      }
      await multi
        .zremrangebyscore(full(key), 0, at - keepMs)
        .pexpire(full(key), keepMs)
        .exec();
    },
    count: (key, at, until) => redis.zcount(full(key), at, until),
    async since(key, at, until) {
      const flat = await redis.zrangebyscore(full(key), at, until ?? '+inf', 'WITHSCORES');
      return Array.from({ length: flat.length / 2 }, (_, i) => [
        flat[2 * i],
        Number(flat[2 * i + 1]),
      ]);
    },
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
      // One row per account in a statement, and always in the same order: two of these may overlap.
      const strongest = new Map<string, WaveAccount>();
      for (const a of accounts) {
        const old = strongest.get(whoOf(a));
        if (!old || STRENGTH[a.reason] > STRENGTH[old.reason]) strongest.set(whoOf(a), a);
      }
      const sorted = [...strongest].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, a]) => a);
      const rank = (reason: unknown) =>
        sql`array_position(${sql.param(BY_STRENGTH)}::text[], ${reason}::text)`;
      for (const rows of inRows(sorted)) {
        await db
          .insert(panicAccounts)
          .values(rows.map((a) => ({ ...a, panicId })))
          .onConflictDoUpdate({
            target: [panicAccounts.panicId, panicAccounts.platform, panicAccounts.userId],
            set: { reason: sql`excluded.reason` },
            setWhere: sql`${rank(sql`excluded.reason`)} > ${rank(panicAccounts.reason)}`,
          });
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
  return {
    async seen(viewers) {
      for (const rows of inRows(viewers)) await rememberViewers(db, rows);
    },
    async knownBefore(accounts) {
      const known = accounts.map(() => false);
      /** Marks who a query finds; it gets the accounts not known yet, as rows of `who`. */
      const mark = async (query: (who: SQL) => SQL) => {
        const open = accounts.map((a, i) => ({ ...a, i })).filter(({ i }) => !known[i]);
        if (!open.length) return;
        const who = sql`unnest(
          ${sql.param(open.map((a) => a.i))}::int[],
          ${sql.param(open.map((a) => a.platform))}::text[],
          ${sql.param(open.map((a) => a.userId))}::text[],
          ${sql.param(open.map((a) => a.before.toISOString()))}::timestamptz[]
        ) AS who(i, platform, user_id, before)`;
        const { rows } = await db.execute<{ i: number }>(query(who));
        for (const { i } of rows) known[i] = true;
      };
      const same = (table: { platform: AnyColumn; userId: AnyColumn }) =>
        sql`${table.platform} = who.platform AND ${table.userId} = who.user_id`;
      await mark(
        (who) => sql`
          SELECT who.i FROM ${who} JOIN ${seenViewers} ON ${same(seenViewers)}
            WHERE ${seenViewers.firstSeenAt} < who.before OR ${seenViewers.privileged}
          UNION SELECT who.i FROM ${who} JOIN ${loyaltyPoints} ON ${same(loyaltyPoints)}
            WHERE ${loyaltyPoints.balance} > 0
          UNION SELECT who.i FROM ${who} JOIN ${activeViewers} ON ${same(activeViewers)}
            WHERE ${activeViewers.joinedAt} < who.before
          UNION SELECT who.i FROM ${who} JOIN ${tempVips} ON ${tempVips.userId} = who.user_id`,
      );
      // The logs have no index on the viewer, so each is read once, for all who are left.
      await mark(
        (who) => sql`
          SELECT DISTINCT who.i FROM ${who} JOIN ${chatMessages} ON ${same(chatMessages)}
            WHERE ${chatMessages.timestamp} < who.before`,
      );
      await mark(
        (who) => sql`
          SELECT DISTINCT who.i FROM ${who} JOIN ${events}
            ON ${same({ platform: events.platform, userId: events.sourceUserId })}
            WHERE ${events.createdAt} < who.before
              OR ${events.type} = ANY(${sql.param(SUPPORT_TYPES)}::text[])`,
      );
      return known;
    },
  };
}
