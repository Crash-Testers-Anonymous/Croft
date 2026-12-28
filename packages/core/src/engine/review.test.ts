import { inspect } from 'node:util';
import type { Database } from '@streamtool/db';
import { actionRuns, touchStreamSession } from '@streamtool/db';
import type { StreamEvent } from '@streamtool/shared';
import { DrizzleQueryError } from 'drizzle-orm/errors';
import type { Redis } from 'ioredis';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { runAction, runQueued } from '../executor.js';
import { registerFlowSteps } from '../plugins/builtin/flow.js';
import { registerActionStep } from '../plugins/registry.js';
import * as settings from '../repo/settings.js';
import * as repo from '../repo.js';
import { getLiveSession } from '../stream-session.js';
import { countChatLine, takeChatLines } from './chat-lines.js';
import { keepsContent, missingForRerun, privateTrace, storedEvent } from './history-event.js';
import { redact, redactStepParams } from './redact.js';
import { type RunRow, RunStore } from './runs.js';

const chat: StreamEvent = {
  id: 'e',
  timestamp: new Date().toISOString(),
  platform: 'twitch',
  type: 'chat.command',
  source: { userId: '42', username: 'viewer_one', displayName: 'Viewer One' },
  data: { args: ['x'.repeat(2000)] },
};

const logging = (chatOn: boolean, eventsOn = false) =>
  vi.spyOn(settings, 'getLoggingSettings').mockResolvedValue({
    chatLoggingEnabled: chatOn,
    eventLoggingEnabled: eventsOn,
    retentionDays: undefined,
  });

afterEach(() => vi.restoreAllMocks());

/** Records what the store writes; every select answers with the next queued rows. */
function fakeDb(selects: unknown[][] = []) {
  const written: Record<string, unknown>[] = [];
  const chain = (rows: unknown[]) =>
    Object.assign(Promise.resolve(rows), { where: () => Promise.resolve(rows) });
  const db = {
    select: () => ({ from: () => chain(selects.shift() ?? []) }),
    insert: () => ({
      values: async (v: Record<string, unknown>) => {
        written.push(v);
      },
    }),
    update: () => ({
      set: (v: Record<string, unknown>) => {
        written.push(v);
        return { where: async () => [] };
      },
    }),
  } as unknown as Database;
  return { db, written };
}

describe('queued runs keep the real event', () => {
  it('stores it apart from the redacted history copy and clears it at the end', async () => {
    logging(true);
    const { db, written } = fakeDb([[{ count: 0 }], [{ event: { type: 'chat.command' } }]]);
    const store = new RunStore(db);
    await store.enqueue({ actionId: 1, actionName: 'a', origin: 'event', event: chat }, 'q');
    expect(written[0].liveEvent).toEqual(chat);
    expect(written[0].event).toMatchObject({ partial: true });
    expect(JSON.stringify(written[0].event).length).toBeLessThan(1500);
    await store.finish(1, true, []);
    expect(written[1].liveEvent).toBeNull();
    expect(actionRuns.liveEvent).toBeDefined();
  });

  it('keeps the event out of the error when the queue cannot be written', async () => {
    logging(false);
    const { db } = fakeDb([[{ count: 0 }]]);
    const cause = new Error('connection lost');
    const values = async (row: unknown) => {
      throw new DrizzleQueryError('insert into "action_runs"', [JSON.stringify(row)], cause);
    };
    Object.assign(db, { insert: () => ({ values }) });
    const run = { actionId: 1, actionName: 'a', origin: 'event', event: chat } as const;
    const error = await new RunStore(db).enqueue(run, 'q').catch((err) => err);
    expect(error).toMatchObject({ message: expect.stringContaining('queue'), cause });
    expect(inspect(error, { depth: 9 })).not.toContain(chat.source.username);
  });

  it('runs a waiting action on the real event, not the history copy', async () => {
    const seen: unknown[] = [];
    registerActionStep(
      { name: 'test.event', type: 'action-step', version: '1', entry: 'test' },
      {
        type: 'test.event',
        schema: {},
        execute: async (context) => {
          seen.push(context.event);
          return { ok: true };
        },
      },
    );
    vi.spyOn(repo, 'loadActionSteps').mockResolvedValue([
      { stepType: 'test.event', params: {} },
    ] as never);
    const db = {
      select: () => ({
        from: () => ({ where: () => ({ limit: async () => [{ id: 1, name: 'a' }] }) }),
      }),
    } as unknown as Database;
    const row = { id: 5, actionId: 1, event: { private: true }, liveEvent: chat, depth: 0 };
    await runQueued({ ...row, chain: [], queue: 'q' } as unknown as RunRow, {
      db,
      publisher: {} as Redis,
    });
    expect(seen).toEqual([chat]);
  });

  it('refuses to re-run a copy with values missing', () => {
    expect(missingForRerun(storedEvent(chat, true))).toMatch(/removed/);
    expect(missingForRerun(storedEvent(chat, false))).toMatch(/not stored/);
    expect(missingForRerun(storedEvent({ ...chat, data: {} }, true))).toBeNull();
  });
});

describe('history privacy', () => {
  it('keeps viewer content only when logging covers the event type', async () => {
    const donation = { ...chat, type: 'donation' as const };
    logging(false, false);
    expect(await keepsContent({} as Database, chat)).toBe(false);
    expect(await keepsContent({} as Database, donation)).toBe(false);
    logging(true, false);
    expect(await keepsContent({} as Database, chat)).toBe(true);
    expect(await keepsContent({} as Database, donation)).toBe(false);
    logging(false, true);
    expect(await keepsContent({} as Database, donation)).toBe(true);
    const timer = { ...chat, platform: 'internal' as const };
    timer.source = { userId: 'scheduler', username: 'scheduler', displayName: 'Timer' };
    expect(await keepsContent({} as Database, timer)).toBe(true);
  });

  it('keeps no viewer data otherwise, and never an e-mail address', () => {
    expect(storedEvent(chat, false)).toEqual({
      type: 'chat.command',
      platform: 'twitch',
      id: 'e',
      private: true,
    });
    const trace = [
      { stepType: 'chat.send', params: { message: 'hi' }, ok: false, level: 0, error: 'no Viewer' },
    ];
    expect(JSON.stringify(privateTrace(trace))).not.toMatch(/hi|Viewer/);
    const paypal = {
      ...chat,
      source: { userId: 'a.donor@example.com', username: 'd', displayName: 'D' },
      data: { note: 'mail me at a.donor@example.co.uk' },
    };
    expect(JSON.stringify(storedEvent(paypal, true))).not.toContain('@example');
  });
});

describe('redaction', () => {
  const hook = ['https://hooks.slack.com/services', 'T000', 'B000', 'abcdef'].join('/');

  it.each([
    ['a Slack webhook', { url: hook }, 'abcdef'],
    ['JSON inside a string', { body: '{"password":"hunter22"}' }, 'hunter22'],
    ['a name/value pair', { headers: [{ name: 'Authorization', value: 'k-9931' }] }, 'k-9931'],
    ['an assignment in text', { note: ['const apiKey', "'k-1234567';"].join(' = ') }, 'k-1234567'],
  ])('removes %s', (_name, value, secret) => {
    expect(JSON.stringify(redact(value))).not.toContain(secret);
  });

  it('never stores custom code, also inside a random branch', () => {
    const code = { code: 'fetch(x, "s3cr3t")' };
    const nested = { branches: [{ steps: [{ stepType: 'code.execute', params: code }] }] };
    expect(JSON.stringify(redactStepParams('code.execute', code))).not.toContain('s3cr3t');
    expect(JSON.stringify(redactStepParams('random', nested))).not.toContain('s3cr3t');
  });

  it('redacts a step error', async () => {
    registerActionStep(
      { name: 'test.fail', type: 'action-step', version: '1', entry: 'test' },
      {
        type: 'test.fail',
        schema: {},
        execute: async () => ({ ok: false, error: 'rejected Bearer abcdefgh12345' }),
      },
    );
    const errors: (string | undefined)[] = [];
    const runs = {
      begin: async () => 1,
      finish: async (_i: number, _o: boolean, steps: { error?: string }[]) => {
        errors.push(steps[0].error);
      },
    } as unknown as RunStore;
    await runAction({ id: 1, name: 'a', steps: [{ stepType: 'test.fail' }] as never }, chat, {
      db: {} as Database,
      publisher: {} as Redis,
      runs,
    });
    expect(errors).toEqual(['rejected [redacted]']);
  });
});

describe('stale live sessions', () => {
  const hours = (n: number) => new Date(Date.now() - n * 3_600_000);
  const dbWith = (rows: unknown[]) =>
    ({ select: () => ({ from: () => ({ where: async () => rows }) }) }) as unknown as Database;

  it('counts a 12-hour stream that is still seen, not one nobody has seen', async () => {
    const long = { id: 1, platform: 'twitch', startedAt: hours(12), lastSeenAt: hours(0.05) };
    const left = { id: 2, platform: 'youtube', startedAt: hours(30), lastSeenAt: hours(29) };
    expect((await getLiveSession(dbWith([long, left])))?.platforms).toEqual(['twitch']);
    expect(await getLiveSession(dbWith([left]))).toBeNull();
  });

  it('refreshes the open session on a heartbeat', async () => {
    const { db, written } = fakeDb();
    await touchStreamSession(db, 'twitch');
    expect(written[0].lastSeenAt).toBeInstanceOf(Date);
  });
});

describe('queue worker', () => {
  it('claims nothing until it can run it', () => {
    const update = vi.fn();
    new RunStore({ update } as unknown as Database).kick('q');
    expect(update).not.toHaveBeenCalled();
  });
});

describe('rotating message position', () => {
  const posted: Record<string, number>[] = [];
  beforeAll(() => {
    const db = {
      insert: () => ({
        values: (v: { rotations: Record<string, number> }) => {
          posted.push(v.rotations);
          return { onConflictDoUpdate: () => ({ returning: async () => [v] }) };
        },
      }),
    } as unknown as Database;
    registerFlowSteps({
      db,
      publisher: { publish: async () => 1 } as unknown as Redis,
      wsBroadcast: () => undefined,
    });
  });

  it('is kept per step, including steps inside random branches', async () => {
    const rotate = { stepType: 'chat.rotate', params: { messages: ['a', 'b'] } };
    const random = { stepType: 'random', params: { branches: [{ steps: [rotate] }] } };
    await runAction(
      { id: 1, name: 'a', steps: [rotate, rotate, random] as never },
      { ...chat, platform: 'internal' },
      { db: {} as Database, publisher: {} as Redis },
    );
    expect(posted.map((p) => Object.keys(p)[0])).toEqual(['0', '1', '2.0.0']);
  });
});

describe('chat lines', () => {
  const account = (platform: string, role: string, externalUserId: string, username: string) => ({
    platform,
    role,
    externalUserId,
    username,
    enabled: true,
  });
  const line = (platform: string, userId: string, username: string, data = {}) =>
    countChatLine({
      type: 'chat.message',
      platform: platform as StreamEvent['platform'],
      source: { userId, username, displayName: username },
      data,
    });

  it('leaves out what the install posted itself, on every platform', () => {
    takeChatLines();
    line('twitch', '1', 'mybot');
    line('twitch', '2', 'streamer'); // counts: a bot posts for Twitch
    line('kick', 'kick:7', 'me'); // no Kick bot: the streamer account posts
    line('youtube', 'UCx', 'UCx', { fromSelf: true });
    line('tiktok', '3', 'viewer');
    expect(
      takeChatLines([
        account('twitch', 'bot', '1', 'mybot'),
        account('twitch', 'streamer', '2', 'streamer'),
        account('kick', 'streamer', '7', 'me'),
      ]),
    ).toBe(2);
  });
});
