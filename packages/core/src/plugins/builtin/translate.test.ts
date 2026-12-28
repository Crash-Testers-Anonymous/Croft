import type { Database } from '@streamtool/db';
import type { ActionStepContext, StreamEvent } from '@streamtool/shared';
import { clearAllCached } from '@streamtool/shared';
import type { Redis } from 'ioredis';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as repo from '../../repo.js';
import { registerBuiltinSteps } from '../builtin.js';
import { actionStepRegistry } from '../registry.js';

let settings: Record<string, unknown> = {};
let lastMessages: unknown[] = [];
// `select().from().where()` reads the settings; `.orderBy().limit()` reads the chat log.
const where = () => {
  const rows = Promise.resolve([{ settings }]) as Promise<unknown> & Record<string, unknown>;
  rows.orderBy = () => ({ limit: async () => lastMessages });
  return rows;
};
const db = { select: () => ({ from: () => ({ where }) }) } as unknown as Database;
const publish = vi.fn().mockResolvedValue(1);
let count = 0;
const publisher = {
  publish,
  incr: async () => ++count,
  expire: async () => 1,
} as unknown as Redis;

const run = async (type: string, event: Partial<StreamEvent>, args?: string[]) => {
  const full = {
    id: '1',
    timestamp: new Date().toISOString(),
    platform: 'twitch',
    type: 'chat.message',
    source: { userId: 'u', username: 'v', displayName: 'Viewer' },
    data: {},
    ...event,
  } as StreamEvent;
  if (args) full.data = { ...(full.data as object), args };
  await actionStepRegistry.get(type)!.execute({ event: full } as ActionStepContext, {});
};
const commands = () => publish.mock.calls.map((c) => JSON.parse(c[1] as string));

registerBuiltinSteps({ db, publisher, wsBroadcast: vi.fn() });

beforeEach(() => {
  clearAllCached();
  settings = {};
  lastMessages = [];
  count = 0;
  publish.mockClear();
  vi.restoreAllMocks();
  vi.spyOn(repo, 'getEnabledAutomodRules').mockResolvedValue([]);
});

describe('translate.auto', () => {
  const foreign = { data: { text: 'hola a todos amigos' } };

  it('does nothing until it is switched on', async () => {
    await run('translate.auto', foreign);
    expect(publish).not.toHaveBeenCalled();
  });

  it('asks the ai service, and stops at the per-minute limit', async () => {
    settings = { autoTranslate: true, autoPerMinute: 2 };
    for (let i = 0; i < 4; i++) await run('translate.auto', foreign);
    expect(commands()).toHaveLength(2);
    expect(commands()[0]).toMatchObject({
      target: 'ai',
      type: 'translate.chat',
      payload: { to: 'en', chat: false, overlay: true },
    });
  });

  it('never translates a message with a link, automatically or on request', async () => {
    settings = { autoTranslate: true };
    await run('translate.auto', { data: { text: 'mira www.evil.example amigos' } });
    await run('translate.command', { type: 'chat.command' }, ['ver', 'https://evil.example']);
    expect(publish).not.toHaveBeenCalled();
  });

  it('never translates what automod would act on', async () => {
    settings = { autoTranslate: true };
    vi.spyOn(repo, 'getEnabledAutomodRules').mockResolvedValue([
      { ruleType: 'word', pattern: 'amigos', exemptAtLevel: 'moderator' } as never,
    ]);
    await run('translate.auto', foreign);
    await run('translate.command', { type: 'chat.command' }, ['amigos', 'hola']);
    expect(publish).not.toHaveBeenCalled();
  });

  it('puts TikTok translations on the overlay, since it cannot be replied to', async () => {
    settings = { autoTranslate: true, autoOutput: 'chat' };
    await run('translate.auto', { ...foreign, platform: 'tiktok' });
    expect(commands()[0].payload).toMatchObject({ chat: false, overlay: true });
  });
});

describe('translate.command', () => {
  it('translates the given text into the given language, answering in chat', async () => {
    await run('translate.command', { platform: 'kick' }, ['to:fr', 'good', 'evening']);
    expect(commands()[0].payload).toMatchObject({ text: 'good evening', to: 'fr', chat: true });
  });

  it('takes the last message when given nothing', async () => {
    lastMessages = [{ content: 'guten Abend', userId: 'z', username: 'z', displayName: 'Zed' }];
    await run('translate.command', {}, []);
    expect(commands()[0].payload).toMatchObject({ text: 'guten Abend', name: 'Zed' });
  });

  it('explains itself when there is nothing to translate', async () => {
    await run('translate.command', {}, []);
    expect(commands()[0]).toMatchObject({ target: 'twitch', type: 'chat.send' });
  });
});
