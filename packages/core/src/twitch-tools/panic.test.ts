import type { StreamEvent } from '@streamtool/shared';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  normalizeMessage,
  type Panic,
  PanicService,
  type PanicStore,
  type StoredAccount,
  type WindowStore,
} from './panic.js';
import { type PanicSettings, panicSettingsSchema } from './settings.js';
import { CHAT_BEFORE, fakeTwitch } from './test-fakes.js';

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
        startedAt: new Date(),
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
        if (accounts.some((x) => x.panicId === panicId && x.userId === a.userId)) continue;
        accounts.push({ ...a, panicId, id: accounts.length + 1, removedAt: null, error: null });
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
    async add(key, member, at) {
      const set = data.get(key) ?? new Map<string, number>();
      data.set(key, set.set(member, at));
    },
    since: async (key, at) =>
      [...(data.get(key) ?? [])].filter(([, t]) => t >= at).map(([member]) => member),
    async clear(keys) {
      for (const key of keys) data.delete(key);
    },
  };
}

function event(
  type: 'follow' | 'chat.message',
  user: string,
  data: Record<string, unknown> = {},
): StreamEvent {
  return {
    id: user,
    platform: 'twitch',
    type,
    timestamp: new Date().toISOString(),
    source: { userId: user, username: user, displayName: user },
    data,
  };
}

describe('PanicService', () => {
  let clock: number;
  let memory: ReturnType<typeof memoryStore>;
  let twitch: ReturnType<typeof fakeTwitch>;
  let variables: Map<string, unknown>;
  let commands: { target: string; type: string; payload: Record<string, unknown> }[];
  let settings: PanicSettings;
  let scopes: boolean;
  let service: PanicService;

  beforeEach(() => {
    clock = 1_000_000;
    memory = memoryStore();
    twitch = fakeTwitch();
    variables = new Map();
    commands = [];
    settings = panicSettingsSchema.parse({});
    scopes = true;
    service = new PanicService({
      store: memory.store,
      window: memoryWindow(),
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
  });

  it('mutes everything, then puts back exactly what was there', async () => {
    variables.set('alerts_enabled', true);
    settings = panicSettingsSchema.parse({ followerOnlyMinutes: 60, emoteOnly: true });
    await service.activate('test');
    expect(variables.get('alerts_enabled')).toBe(false);
    expect(variables.get('tts_paused')).toBe(true);
    expect(twitch.setShield).toHaveBeenLastCalledWith(true);
    expect(twitch.setChatSettings).toHaveBeenLastCalledWith({
      ...CHAT_BEFORE,
      followerOnly: true,
      followerOnlyMinutes: 60,
      emoteOnly: true,
    });
    expect(commands).toContainEqual({
      target: 'tts',
      type: 'tts.pause',
      payload: { paused: true },
    });

    expect(await service.undo()).toEqual({ ok: true, warnings: [] });
    expect(variables.get('alerts_enabled')).toBe(true);
    expect(variables.get('tts_paused')).toBeNull();
    expect(twitch.setShield).toHaveBeenLastCalledWith(false);
    expect(twitch.setChatSettings).toHaveBeenLastCalledWith(CHAT_BEFORE);
  });

  it('leaves alerts off and Shield Mode on if they already were', async () => {
    variables.set('alerts_enabled', false);
    twitch.getShield.mockResolvedValue(true);
    await service.activate('test');
    await service.undo();
    expect(variables.get('alerts_enabled')).toBe(false);
    expect(twitch.setShield).not.toHaveBeenCalledWith(false);
  });

  it('keeps the first snapshot when pressed twice', async () => {
    await service.activate('one');
    twitch.getChatSettings.mockResolvedValue({ ...CHAT_BEFORE, emoteOnly: true });
    await service.activate('two');
    expect(memory.panics).toHaveLength(1);
    await service.undo();
    expect(twitch.setChatSettings).toHaveBeenLastCalledWith(CHAT_BEFORE);
  });

  it('stays open for another try when Twitch cannot be restored', async () => {
    await service.activate('test');
    twitch.setChatSettings.mockRejectedValueOnce(new Error('Twitch is down'));
    const first = await service.undo();
    expect(first.ok).toBe(false);
    expect(memory.panics[0].endedAt).toBeNull();
    expect((await service.undo()).ok).toBe(true);
    expect(memory.panics[0].endedAt).not.toBeNull();
  });

  it('still mutes locally without the Twitch permissions, and says so', async () => {
    scopes = false;
    const panic = await service.activate('test');
    expect(variables.get('alerts_enabled')).toBe(false);
    expect(twitch.setShield).not.toHaveBeenCalled();
    expect(panic.warnings.join(' ')).toContain('reconnect Twitch');
    await service.undo();
    expect(twitch.setChatSettings).not.toHaveBeenCalled();
  });

  it('does not trip by itself until switched on', async () => {
    for (let i = 0; i < 100; i++) await service.observe(event('follow', `bot${i}`));
    expect(memory.panics).toHaveLength(0);
  });

  it('trips on a burst of follows, lists them, and does not re-trip on the same ones', async () => {
    settings = panicSettingsSchema.parse({ autoFollows: true, followThreshold: 5 });
    for (let i = 0; i < 7; i++) await service.observe(event('follow', `bot${i}`));
    expect(memory.panics).toHaveLength(1);
    expect(memory.accounts).toHaveLength(7);
    await service.undo();
    await service.observe(event('follow', 'late'));
    expect(memory.panics).toHaveLength(1);
  });

  it('ignores slow follows', async () => {
    settings = panicSettingsSchema.parse({ autoFollows: true, followThreshold: 5 });
    for (let i = 0; i < 20; i++) {
      await service.observe(event('follow', `viewer${i}`));
      clock += 30_000;
    }
    expect(memory.panics).toHaveLength(0);
  });

  it('trips on the same message from many accounts, but not from one or from subscribers', async () => {
    settings = panicSettingsSchema.parse({ autoMessages: true, messageThreshold: 3 });
    const text = 'you are all terrible people';
    for (let i = 0; i < 10; i++) await service.observe(event('chat.message', 'one', { text }));
    for (let i = 0; i < 5; i++) {
      await service.observe(event('chat.message', `sub${i}`, { text, userLevel: 'subscriber' }));
    }
    expect(memory.panics).toHaveLength(0);
    await service.observe(
      event('chat.message', 'two', { text: 'You ARE all terrible people!!! 7' }),
    );
    await service.observe(event('chat.message', 'three', { text }));
    expect(memory.panics).toHaveLength(1);
    expect(memory.accounts.map((a) => a.userId).sort()).toEqual(['one', 'three', 'two']);
  });

  it('removes only the chosen accounts and reports platforms it cannot do', async () => {
    await service.observe(event('follow', 'a'));
    await service.observe({ ...event('follow', 'b'), platform: 'tiktok' });
    await service.observe({ ...event('follow', 'c'), platform: 'youtube' });
    await service.activate('test');
    expect(await service.remove([])).toEqual({ removed: 0, failed: 0 });
    expect(twitch.ban).not.toHaveBeenCalled();
    expect(await service.remove()).toEqual({ removed: 2, failed: 1 });
    expect(twitch.ban).toHaveBeenCalledWith('a', expect.any(String));
    expect(commands).toContainEqual({
      target: 'youtube',
      type: 'mod.ban',
      payload: { userId: 'c' },
    });
    expect(memory.accounts.find((a) => a.userId === 'b')?.error).toContain('tiktok');
  });

  it('refuses to undo when not on', async () => {
    await expect(service.undo()).rejects.toThrow('not on');
  });

  it('compares messages without case, spacing, punctuation or numbers', () => {
    expect(normalizeMessage('  H a t e!!! 123 ')).toBe('hate');
  });
});
