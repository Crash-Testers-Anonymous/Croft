import type { StreamEvent } from '@streamtool/shared';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  type KnownStore,
  normalizeMessage,
  type Panic,
  PanicService,
  type PanicStore,
  type StoredAccount,
  type WindowStore,
} from './panic.js';
import { type PanicSettings, panicSettingsSchema } from './settings.js';
import { CHAT_BEFORE, fakeTwitch } from './test-fakes.js';
import { TwitchError } from './twitch-api.js';

/** The database and the service share one clock. */
let clock = 0;

function memoryStore() {
  const panics: Panic[] = [];
  const accounts: (StoredAccount & { panicId: number })[] = [];
  const store: PanicStore = {
    active: async () => structuredClone(panics.find((p) => !p.endedAt) ?? null),
    latest: async () => structuredClone(panics.at(-1) ?? null),
    async insert(reason, snapshot) {
      const row = {
        id: panics.length + 1,
        reason,
        snapshot: structuredClone(snapshot),
        warnings: [],
        startedAt: new Date(clock),
        endedAt: null,
      };
      panics.push(row);
      return structuredClone(row);
    },
    async update(id, patch) {
      Object.assign(panics.find((p) => p.id === id) as Panic, structuredClone(patch));
    },
    async addAccounts(panicId, list) {
      for (const a of list) {
        const rank = ['follow', 'burst', 'flood'];
        const old = accounts.find((x) => x.panicId === panicId && x.userId === a.userId);
        if (old) {
          if (rank.indexOf(a.reason) > rank.indexOf(old.reason)) old.reason = a.reason;
          continue;
        }
        accounts.push({
          ...a,
          panicId,
          id: accounts.length + 1,
          removedAt: null,
          removal: null,
          pending: null,
          error: null,
        });
      }
    },
    accounts: async (panicId) => accounts.filter((a) => a.panicId === panicId),
    async updateAccount(id, patch) {
      Object.assign(accounts.find((a) => a.id === id) as StoredAccount, patch);
    },
  };
  return { store, panics, accounts };
}

function memoryWindow(): WindowStore {
  const data = new Map<string, Map<string, number>>();
  return {
    async add(key, members, at) {
      const set = data.get(key) ?? new Map<string, number>();
      for (const member of members) set.set(member, at);
      data.set(key, set);
    },
    count: async (key, at, until) =>
      [...(data.get(key) ?? [])].filter(([, t]) => t >= at && t <= until).length,
    since: async (key, at, until = Number.POSITIVE_INFINITY) =>
      [...(data.get(key) ?? [])].filter(([, t]) => t >= at && t <= until),
    async clear(keys) {
      for (const key of keys) data.delete(key);
    },
  };
}

function memoryKnown() {
  const seen = new Map<string, { at: Date; privileged: boolean }>();
  /** Accounts with points, watch time or history, as Postgres would report them. */
  const history = new Set<string>();
  const known: KnownStore = {
    async seen(viewers) {
      for (const { platform, userId, username, at, privileged } of viewers) {
        const key = `${platform}:${userId || username}`;
        const old = seen.get(key);
        seen.set(key, { at: old?.at ?? at, privileged: privileged || Boolean(old?.privileged) });
      }
    },
    knownBefore: async (accounts) =>
      accounts.map(({ platform, userId, before }) => {
        const row = seen.get(`${platform}:${userId}`);
        return history.has(userId) || Boolean(row && (row.privileged || row.at < before));
      }),
  };
  return { known, history };
}

/** The shapes the connectors really publish (packages/twitch chat.ts and normalize.ts). */
function event(
  type: StreamEvent['type'],
  user: string,
  data: Record<string, unknown>,
): StreamEvent {
  return {
    id: `${type}-${user}`,
    platform: 'twitch',
    type,
    timestamp: new Date(clock).toISOString(),
    source: { userId: user, username: user, displayName: user },
    data,
  };
}
const follow = (user: string) => event('follow', user, { followedAt: '2026-12-27T18:00:00.000Z' });
const chat = (user: string, text: string, extra: Record<string, unknown> = {}) =>
  event('chat.message', user, {
    text,
    bits: 0,
    isCheer: false,
    emoteOffsets: {},
    userLevel: 'everyone',
    messageId: `m-${user}`,
    isFirstTimeChatter: true,
    ...extra,
  });
const HATE = 'you are all terrible people';

describe('PanicService', () => {
  let memory: ReturnType<typeof memoryStore>;
  let knowledge: ReturnType<typeof memoryKnown>;
  let twitch: ReturnType<typeof fakeTwitch>;
  let variables: Map<string, unknown>;
  let commands: { target: string; type: string; payload: Record<string, unknown> }[];
  let settings: PanicSettings;
  let scopes: boolean;
  let service: PanicService;
  let window: WindowStore;

  const build = () =>
    new PanicService({
      store: memory.store,
      window,
      known: knowledge.known,
      settings: async () => settings,
      twitch,
      say: async () => {},
      command: async (c) => {
        commands.push(c);
      },
      getVariable: async (key) => variables.get(key),
      setVariable: async (key, value) => {
        variables.set(key, value);
      },
      hasScope: async () => scopes,
      now: () => clock,
    });

  beforeEach(() => {
    clock = 10_000_000;
    memory = memoryStore();
    knowledge = memoryKnown();
    window = memoryWindow();
    twitch = fakeTwitch();
    variables = new Map();
    commands = [];
    settings = panicSettingsSchema.parse({});
    scopes = true;
    service = build();
  });

  const listed = () => memory.accounts.map((a) => `${a.userId}:${a.reason}`).sort();
  const ids = () => memory.accounts.map((a) => a.id);
  async function removeAll(action?: 'timeout' | 'ban') {
    await service.remove(ids(), action);
    await service.idle();
  }

  it('mutes first, then talks to Twitch', async () => {
    const order: string[] = [];
    twitch.getShield.mockImplementation(async () => {
      order.push(`shield:${variables.get('alerts_enabled')}:${variables.get('tts_paused')}`);
      return false;
    });
    await service.activate('test');
    expect(order[0]).toBe('shield:false:true');
    expect(commands.map((c) => c.type)).toEqual(['alerts.gate', 'tts.pause']);
  });

  it('puts back what it changed', async () => {
    variables.set('alerts_enabled', true);
    settings = panicSettingsSchema.parse({ followerOnlyMinutes: 60, emoteOnly: true });
    let live = { ...CHAT_BEFORE };
    twitch.getChatSettings.mockImplementation(async () => ({ ...live }));
    twitch.setChatSettings.mockImplementation(async (next) => {
      live = next;
    });
    let shield = false;
    twitch.getShield.mockImplementation(async () => shield);
    twitch.setShield.mockImplementation(async (on: boolean) => {
      shield = on;
    });
    await service.activate('test');
    expect(live).toMatchObject({ emoteOnly: true, followerOnlyMinutes: 60 });
    expect(await service.undo()).toEqual({ ok: true, warnings: [] });
    expect(live).toEqual(CHAT_BEFORE);
    expect(shield).toBe(false);
    expect(variables.get('alerts_enabled')).toBe(true);
    expect(variables.get('tts_paused')).toBeNull();
  });

  it('leaves alone what somebody changed since, and what it never touched', async () => {
    settings = panicSettingsSchema.parse({ emoteOnly: true, followerOnlyMinutes: 60 });
    twitch.getShield.mockResolvedValueOnce(false).mockResolvedValue(true);
    await service.activate('test');
    // A moderator turned alerts back on, set followers-only to a day and enabled slow mode.
    variables.set('alerts_enabled', true);
    twitch.getChatSettings.mockResolvedValue({
      ...CHAT_BEFORE,
      emoteOnly: true,
      followerOnlyMinutes: 1440,
      slow: true,
      slowSeconds: 20,
    });
    await service.undo();
    expect(variables.get('alerts_enabled')).toBe(true);
    expect(twitch.setChatSettings).toHaveBeenLastCalledWith({
      ...CHAT_BEFORE,
      emoteOnly: false,
      followerOnlyMinutes: 1440,
      slow: true,
      slowSeconds: 20,
    });
  });

  it('leaves alerts off and Shield Mode on if they already were', async () => {
    variables.set('alerts_enabled', false);
    twitch.getShield.mockResolvedValue(true);
    await service.activate('test');
    await service.undo();
    expect(variables.get('alerts_enabled')).toBe(false);
    expect(twitch.setShield).not.toHaveBeenCalledWith(false);
    expect(twitch.setChatSettings).not.toHaveBeenCalled();
  });

  it('reads Shield Mode back after a timeout, and leaves it on when the earlier state is unknown', async () => {
    twitch.getShield
      .mockRejectedValueOnce(new TwitchError('The Twitch service did not answer.', false))
      .mockResolvedValue(true);
    twitch.setShield.mockRejectedValueOnce(
      new TwitchError('The Twitch service did not answer.', false),
    );
    const panic = await service.activate('test');
    expect(panic.warnings.join(' ')).not.toContain('switch Shield Mode on');
    const result = await service.undo();
    expect(result.ok).toBe(true);
    expect(result.warnings.join(' ')).toContain('Shield Mode was left on');
    expect(twitch.setShield).not.toHaveBeenCalledWith(false);
  });

  it('keeps the first snapshot when pressed twice', async () => {
    await service.activate('one');
    await service.activate('two');
    expect(memory.panics).toHaveLength(1);
  });

  it('stays open for another try when Twitch cannot be restored', async () => {
    settings = panicSettingsSchema.parse({ emoteOnly: true });
    await service.activate('test');
    twitch.getChatSettings.mockRejectedValueOnce(new Error('Twitch is down'));
    expect((await service.undo()).ok).toBe(false);
    expect(memory.panics[0].endedAt).toBeNull();
    expect((await service.undo()).ok).toBe(true);
  });

  it('still mutes locally without the Twitch permissions, and says so', async () => {
    scopes = false;
    const panic = await service.activate('test');
    expect(variables.get('alerts_enabled')).toBe(false);
    expect(twitch.setShield).not.toHaveBeenCalled();
    expect(panic.warnings.join(' ')).toContain('reconnect Twitch');
  });

  it('never lists a viewer just because it is their first message this stream', async () => {
    await service.observe(chat('lurker', 'hello everyone, long time no see'));
    await service.activate('test');
    expect(listed()).toEqual([]);
  });

  it('never lists anyone Croft knows, whatever they do in the wave', async () => {
    knowledge.history.add('regular'); // points, watch time, an old follow or chat
    await service.observe(chat('oldfriend', 'hi all, good to be back'));
    clock += 3_600_000;
    settings = panicSettingsSchema.parse({ messageThreshold: 3 });
    await service.activate('test');
    await service.observe(chat('regular', HATE));
    await service.observe(chat('oldfriend', HATE));
    await service.observe(chat('asub', HATE, { userLevel: 'subscriber' }));
    await service.observe(chat('avip', HATE, { userLevel: 'vip' }));
    await service.observe(chat('amod', HATE, { userLevel: 'moderator' }));
    await service.observe(chat('cheerer', HATE, { bits: 100 }));
    await service.observe(event('subscribe', 'gifted', { tier: '1000', isGift: true }));
    await service.observe(follow('gifted'));
    for (const bot of ['bot1', 'bot2', 'bot3']) await service.observe(chat(bot, HATE));
    expect(listed()).toEqual(['bot1:flood', 'bot2:flood', 'bot3:flood']);
  });

  it('does not trip by itself until switched on', async () => {
    for (let i = 0; i < 100; i++) await service.observe(follow(`bot${i}`));
    expect(memory.panics).toHaveLength(0);
  });

  it('has higher defaults', () => {
    expect(settings).toMatchObject({ followThreshold: 30, messageThreshold: 10 });
  });

  it('marks followers as burst only when they really were one', async () => {
    settings = panicSettingsSchema.parse({ autoFollows: true, followThreshold: 5 });
    for (let i = 0; i < 7; i++) await service.observe(follow(`bot${i}`));
    expect(memory.panics).toHaveLength(1);
    expect(listed().every((a) => a.endsWith(':burst'))).toBe(true);
    await service.undo();
    await service.observe(follow('late'));
    expect(memory.panics).toHaveLength(1);
  });

  it('lists a lone follower during a panic as a follower, not as a burst', async () => {
    await service.activate('test');
    await service.observe(follow('someone'));
    expect(listed()).toEqual(['someone:follow']);
  });

  it('holds the automatic triggers off right after an incoming raid', async () => {
    settings = panicSettingsSchema.parse({
      autoFollows: true,
      followThreshold: 5,
      autoMessages: true,
      messageThreshold: 3,
    });
    await service.observe(event('raid', 'friendlystreamer', { viewers: 80 }));
    for (let i = 0; i < 20; i++) await service.observe(follow(`raider${i}`));
    for (let i = 0; i < 5; i++)
      await service.observe(chat(`raid${i}`, 'PIRATE RAID ARRR'.repeat(2)));
    expect(memory.panics).toHaveLength(0);
    clock += 301_000;
    for (let i = 0; i < 6; i++) await service.observe(follow(`bot${i}`));
    expect(memory.panics).toHaveLength(1);
  });

  it('counts a late event by its own time, and a late raid too', async () => {
    settings = panicSettingsSchema.parse({
      autoFollows: true,
      followThreshold: 5,
      followWindowSeconds: 10,
    });
    const early = Array.from({ length: 4 }, (_, i) => follow(`early${i}`));
    const raid = event('raid', 'friendlystreamer', { viewers: 80 });
    clock += 600_000;
    // Four from ten minutes ago, delivered now, are no wave together with four of this moment.
    for (const e of early) await service.observe(e);
    for (let i = 0; i < 4; i++) await service.observe(follow(`new${i}`));
    expect(memory.panics).toHaveLength(0);
    // Nor does an old raid, delivered now, excuse a wave of this moment.
    await service.observe(raid);
    await service.observe(follow('new4'));
    expect(memory.panics).toHaveLength(1);
  });

  describe('a wave that comes late', () => {
    const follows = (name: string, n: number) =>
      Array.from({ length: n }, (_, i) => follow(`${name}${i}`));
    const observeAll = async (events: StreamEvent[]) => {
      for (const e of events) await service.observe(e);
    };
    beforeEach(() => {
      settings = panicSettingsSchema.parse({
        autoFollows: true,
        followThreshold: 5,
        autoMessages: true,
        messageThreshold: 3,
      });
    });

    it('is logged once when it is too old, without names or text', async () => {
      const write = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
      const said = () =>
        write.mock.calls.map(([line]) => String(line)).filter((line) => line.includes('too old'));
      const wave = [...follows('bot', 9), ...['a', 'b', 'c', 'd'].map((bot) => chat(bot, HATE))];
      clock += 480_000;
      const next = follows('later', 6);
      clock += 480_000;
      const fresh = follows('now', 4); // too few for a wave
      try {
        await observeAll(wave);
        expect(said()).toHaveLength(2); // the follows and the message
        await observeAll(next); // another wave
        await observeAll(fresh);
        expect(said()).toHaveLength(3);
        expect(said()[0]).toContain('"ageSeconds":960');
        expect(said().join()).not.toMatch(/bot\d|terrible/i);
      } finally {
        write.mockRestore();
      }
      expect(memory.panics).toHaveLength(0);
    });

    it('does not start panic mode when it is over', async () => {
      const wave = [...follows('bot', 5), ...['a', 'b', 'c'].map((bot) => chat(bot, HATE))];
      clock += 480_000;
      await observeAll(wave);
      expect(memory.panics).toHaveLength(0);
    });

    it('starts it 60 seconds late', async () => {
      const wave = follows('bot', 5);
      clock += 60_000;
      await observeAll(wave);
      expect(memory.panics).toHaveLength(1);
      expect(listed()).toHaveLength(5);
    });

    it('starts it for the same message 65 seconds late', async () => {
      const wave = ['a', 'b', 'c'].map((bot) => chat(bot, HATE));
      clock += 65_000;
      await observeAll(wave);
      expect(memory.panics).toHaveLength(1);
    });

    it('judges an old burst and a new one by the new one', async () => {
      const old = follows('old', 5);
      clock += 480_000;
      await observeAll(old);
      await observeAll(follows('new', 4));
      expect(memory.panics).toHaveLength(0);
      await service.observe(follow('new4'));
      expect(memory.panics).toHaveLength(1);
      expect(memory.panics[0].reason).toContain('5 follows');
    });

    it('starts it when the platform clock is slightly ahead', async () => {
      clock += 5_000;
      const wave = follows('bot', 5);
      clock -= 5_000;
      await observeAll(wave);
      expect(memory.panics).toHaveLength(1);
    });

    it('still lists who came late once panic mode was started by hand', async () => {
      const wave = follows('bot', 5);
      clock += 240_000;
      await service.activate('by hand');
      await observeAll(wave);
      expect(memory.panics).toHaveLength(1);
      expect(listed()).toHaveLength(5);
    });
  });

  it('ignores emotes when comparing, and counts only strangers', async () => {
    settings = panicSettingsSchema.parse({ autoMessages: true, messageThreshold: 3 });
    knowledge.history.add('regular');
    await service.observe(chat('regular', HATE));
    await service.observe(chat('one', HATE));
    // "Kappa" is an emote here, at code points 28-32.
    await service.observe(chat('two', `${HATE} Kappa`, { emoteOffsets: { '25': ['28-32'] } }));
    expect(memory.panics).toHaveLength(0);
    await service.observe(chat('three', `${HATE} !!! 7`));
    expect(memory.panics).toHaveLength(1);
    expect(listed()).toEqual(['one:flood', 'three:flood', 'two:flood']);
  });

  it('forgets the message window on undo', async () => {
    settings = panicSettingsSchema.parse({ autoMessages: true, messageThreshold: 3 });
    for (const bot of ['a', 'b', 'c']) await service.observe(chat(bot, HATE));
    await service.undo();
    await service.observe(chat('d', HATE));
    expect(memory.panics).toHaveLength(1);
  });

  describe('under load', () => {
    /** Counts the lookups, and holds them until released. */
    function slowDatabase() {
      const asked: string[][] = [];
      const ask = knowledge.known.knownBefore;
      let open = () => {};
      let gate = new Promise<void>((done) => (open = done));
      knowledge.known.knownBefore = async (accounts) => {
        asked.push(accounts.map((a) => a.userId));
        await gate;
        return ask(accounts);
      };
      return {
        asked,
        open: () => open(),
        close: () => {
          gate = new Promise<void>((done) => (open = done));
        },
      };
    }

    it('asks the database nothing about ordinary chat', async () => {
      const { asked } = slowDatabase();
      settings = panicSettingsSchema.parse({ autoMessages: true, autoFollows: true });
      for (let i = 0; i < 500; i++) {
        const word = String(i).replace(/\d/g, (d) => 'abcdefghij'[Number(d)]);
        await service.observe(chat(`viewer${i}`, `something new to say ${word}`));
      }
      expect(asked).toEqual([]);
    });

    it('holds up one event, not the wave, while the database is slow', async () => {
      const database = slowDatabase();
      settings = panicSettingsSchema.parse({ autoMessages: true, messageThreshold: 3 });
      for (const bot of ['a', 'b']) await service.observe(chat(bot, HATE));
      const first = service.observe(chat('c', HATE));
      await expect.poll(() => database.asked).toEqual([['a', 'b', 'c']]);
      let waiting = 0;
      const rest = Array.from({ length: 100 }, async (_, i) => {
        waiting++;
        await service.observe(chat(`d${i}`, HATE));
        waiting--;
      });
      await expect.poll(() => waiting).toBe(1); // the one that starts the next look
      database.open();
      await Promise.all([first, ...rest]);
      expect(memory.panics).toHaveLength(1);
      expect(listed()).toHaveLength(103);
      expect(database.asked).toHaveLength(3); // the look, the list, and everyone who came later
    });

    it('does not count or list who subscribes while the database is looking', async () => {
      const database = slowDatabase();
      settings = panicSettingsSchema.parse({ autoMessages: true, messageThreshold: 3 });
      for (const bot of ['a', 'b']) await service.observe(chat(bot, HATE));
      const look = service.observe(chat('c', HATE));
      await expect.poll(() => database.asked).toHaveLength(1);
      await service.observe(event('subscribe', 'c', { tier: '1000' }));
      database.open();
      await look;
      expect(memory.panics).toHaveLength(0);
    });

    it('looks again at a wave the database could not answer for', async () => {
      settings = panicSettingsSchema.parse({ autoMessages: true, messageThreshold: 3 });
      const ask = knowledge.known.knownBefore;
      knowledge.known.knownBefore = async () => {
        throw new Error('the database is away');
      };
      let begun = false;
      for (const bot of ['a', 'b']) await service.observe(chat(bot, HATE));
      const third = chat('c', HATE);
      await expect(
        service.observe(third, () => {
          begun = true;
        }),
      ).rejects.toThrow('away');
      expect(begun).toBe(false); // so the event reader delivers it again
      knowledge.known.knownBefore = ask;
      clock += 35_000;
      await service.observe(third);
      expect(listed()).toEqual(['a:flood', 'b:flood', 'c:flood']);
    });

    it('does not start again from what it read before an undo', async () => {
      settings = panicSettingsSchema.parse({ autoMessages: true, messageThreshold: 3 });
      for (const bot of ['a', 'b', 'c']) await service.observe(chat(bot, HATE));
      const database = slowDatabase();
      const look = service.observe(chat('d', HATE));
      await expect.poll(() => database.asked).toHaveLength(1);
      await service.undo();
      database.open();
      await look;
      expect(memory.panics).toHaveLength(1);
      expect(listed()).toHaveLength(3);
    });

    it('does not keep an account a stranger for a later wave', async () => {
      settings = panicSettingsSchema.parse({ autoMessages: true, messageThreshold: 3 });
      const early = ['a', 'b', 'c'].map((bot) => chat(bot, HATE));
      settings.autoMessages = false;
      for (const e of early) await service.observe(e);
      settings.autoMessages = true;
      clock += 400_000; // longer than the lookback: now they were here before the wave
      for (const bot of ['a', 'b', 'c']) await service.observe(chat(bot, HATE));
      expect(memory.panics).toHaveLength(0);
    });
  });

  async function wave() {
    await service.activate('test');
    await service.observe(follow('a'));
    await service.observe({ ...follow('b'), platform: 'tiktok' });
    await service.observe({ ...follow('c'), platform: 'youtube' });
  }

  it('times out only the ids given, by default', async () => {
    await wave();
    await service.remove([memory.accounts[0].id]);
    await service.idle();
    expect(twitch.ban).toHaveBeenCalledTimes(1);
    expect(twitch.ban).toHaveBeenCalledWith('a', expect.any(String), 14 * 86_400);
    expect(commands.some((c) => c.type.startsWith('mod.'))).toBe(false);
    expect(await service.remove([999])).toEqual({ queued: 0 });
  });

  it('bans for good only when asked, and reports progress and what it cannot do', async () => {
    await wave();
    await removeAll('ban');
    expect(twitch.ban).toHaveBeenCalledWith('a', expect.any(String), undefined);
    expect(commands.at(-1)).toMatchObject({ type: 'mod.ban', payload: { userId: 'c' } });
    expect((await service.state()).job).toMatchObject({
      running: false,
      total: 3,
      done: 3,
      failed: 1,
    });
  });

  it('runs one removal job at a time', async () => {
    await wave();
    let release = () => {};
    twitch.ban.mockImplementationOnce(() => new Promise<void>((r) => (release = () => r())));
    await service.remove(ids());
    await expect(service.remove(ids())).rejects.toThrow('already running');
    release();
    await service.idle();
  });

  it('lifts only what Croft did', async () => {
    await wave();
    twitch.ban.mockRejectedValueOnce(
      new TwitchError('The user specified in the user_id field is already banned.', true),
    );
    await removeAll();
    expect(memory.accounts[0]).toMatchObject({ removal: null, error: null });
    await service.lift();
    await service.idle();
    expect(twitch.unban).not.toHaveBeenCalled();
    expect(commands.at(-1)).toMatchObject({ type: 'mod.unban', payload: { userId: 'c' } });
  });

  it('treats an unanswered removal as its own when the retry says already banned', async () => {
    await wave();
    twitch.ban
      .mockRejectedValueOnce(new TwitchError('The Twitch service did not answer.', false))
      .mockRejectedValueOnce(new TwitchError('The user is already banned.', true));
    await service.remove([memory.accounts[0].id]);
    await service.idle();
    expect(memory.accounts[0].removedAt).toBeNull();
    await service.remove([memory.accounts[0].id]);
    await service.idle();
    expect(memory.accounts[0].removedAt).not.toBeNull();
    await service.lift();
    await service.idle();
    expect(twitch.unban).toHaveBeenCalledWith('a');
  });

  it('spares a listed account Croft has since learned about', async () => {
    await wave();
    knowledge.history.add('a');
    await removeAll();
    expect(twitch.ban).not.toHaveBeenCalled();
    expect(memory.accounts[0].error).toContain('Left alone');
  });

  it('finishes an interrupted removal after a restart', async () => {
    await wave();
    memory.accounts[0].pending = 'timeout';
    service = build();
    await service.resume();
    await service.idle();
    expect(twitch.ban).toHaveBeenCalledWith('a', expect.any(String), 14 * 86_400);
  });

  it('refuses to undo when not on', async () => {
    await expect(service.undo()).rejects.toThrow('not on');
  });

  it('compares messages without case, spacing, punctuation, numbers or emotes', () => {
    expect(normalizeMessage('  H a t e!!! 123 ')).toBe('hate');
    expect(normalizeMessage('hate [emote:37:KEKW] :yt_face-1:')).toBe('hate');
  });
});
