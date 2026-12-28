import type { Database } from '@streamtool/db';
import type { ActionStepContext, StreamEvent } from '@streamtool/shared';
import type { Redis } from 'ioredis';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as repo from '../../repo.js';
import * as streamTitle from '../../stream-title.js';
import { registerBuiltinSteps } from '../builtin.js';
import { actionStepRegistry } from '../registry.js';

const fakeDb = {} as Database;
const publish = vi.fn().mockResolvedValue(1);
const fakePublisher = { publish } as unknown as Redis;

registerBuiltinSteps({ db: fakeDb, publisher: fakePublisher, wsBroadcast: vi.fn() });

function makeEvent(overrides: Partial<StreamEvent> = {}, args: string[] = []): StreamEvent {
  return {
    id: 'evt-1',
    timestamp: new Date().toISOString(),
    platform: 'twitch',
    type: 'chat.command',
    source: { userId: 'u1', username: 'someviewer', displayName: 'SomeViewer' },
    data: { args },
    ...overrides,
  };
}

function makeContext(event: StreamEvent): ActionStepContext {
  return { event, getVariable: vi.fn(), setVariable: vi.fn(), emit: vi.fn(), log: vi.fn() };
}

function commandPayloads(): Array<{ type: string; target: string; payload: unknown }> {
  return publish.mock.calls.map((call) => JSON.parse(call[1] as string));
}

function lastChatMessage(): string | undefined {
  const chatCall = commandPayloads()
    .reverse()
    .find((c) => c.type === 'chat.send') as { payload: { message: string } } | undefined;
  return chatCall?.payload.message;
}

beforeEach(() => {
  publish.mockClear();
  vi.restoreAllMocks();
});

describe('stream.uptime', () => {
  const step = actionStepRegistry.get('stream.uptime')!;

  it('reports formatted uptime when the platform is currently live', async () => {
    vi.spyOn(repo, 'getOpenSessionStartedAt').mockResolvedValue(new Date(Date.now() - 65_000));
    await step.execute(makeContext(makeEvent()), {});
    expect(lastChatMessage()).toMatch(/^Live for /);
  });

  it('reports not-live when there is no open session', async () => {
    vi.spyOn(repo, 'getOpenSessionStartedAt').mockResolvedValue(null);
    await step.execute(makeContext(makeEvent()), {});
    expect(lastChatMessage()).toMatch(/Not currently live/);
  });
});

describe('stream.followage', () => {
  const step = actionStepRegistry.get('stream.followage')!;

  it('dispatches twitch.followage with the caller identity on Twitch', async () => {
    await step.execute(makeContext(makeEvent({ platform: 'twitch' })), {});
    const cmd = commandPayloads().find((c) => c.type === 'twitch.followage');
    expect(cmd).toMatchObject({ payload: { userId: 'u1', username: 'someviewer' } });
  });

  it('forwards an @-mentioned target username, stripping the @', async () => {
    await step.execute(makeContext(makeEvent({ platform: 'twitch' }, ['@othername'])), {});
    const cmd = commandPayloads().find((c) => c.type === 'twitch.followage');
    expect(cmd).toMatchObject({ payload: { targetUsername: 'othername' } });
  });

  it('replies with a not-available message on non-Twitch platforms instead of dispatching', async () => {
    await step.execute(makeContext(makeEvent({ platform: 'youtube' })), {});
    expect(lastChatMessage()).toMatch(/only available on Twitch/);
    expect(commandPayloads().find((c) => c.type === 'twitch.followage')).toBeUndefined();
  });
});

describe('stream.accountage', () => {
  const step = actionStepRegistry.get('stream.accountage')!;

  it('dispatches twitch.accountage on Twitch', async () => {
    await step.execute(makeContext(makeEvent({ platform: 'twitch' })), {});
    expect(commandPayloads().find((c) => c.type === 'twitch.accountage')).toBeDefined();
  });

  it('dispatches youtube.accountage on YouTube, ignoring any target arg', async () => {
    await step.execute(makeContext(makeEvent({ platform: 'youtube' }, ['@ignored'])), {});
    const cmd = commandPayloads().find((c) => c.type === 'youtube.accountage');
    expect(cmd).toMatchObject({ payload: { userId: 'u1' } });
    expect((cmd as { payload: Record<string, unknown> }).payload.targetUsername).toBeUndefined();
  });

  it('replies with a not-available message on tiktok', async () => {
    await step.execute(makeContext(makeEvent({ platform: 'tiktok' })), {});
    expect(lastChatMessage()).toMatch(/only available on Twitch and YouTube/);
  });
});

describe('alerts.toggle', () => {
  const step = actionStepRegistry.get('alerts.toggle')!;

  it('enables alerts on "!alerts on"', async () => {
    vi.spyOn(repo, 'setVariable').mockResolvedValue(undefined);
    const result = await step.execute(makeContext(makeEvent({}, ['on'])), {});
    expect(repo.setVariable).toHaveBeenCalledWith(fakeDb, 'global', 'alerts_enabled', true);
    expect(result).toEqual({ ok: true, output: { enabled: true } });
    expect(lastChatMessage()).toMatch(/now enabled/);
  });

  it('disables alerts on "!alerts off"', async () => {
    vi.spyOn(repo, 'setVariable').mockResolvedValue(undefined);
    await step.execute(makeContext(makeEvent({}, ['off'])), {});
    expect(repo.setVariable).toHaveBeenCalledWith(fakeDb, 'global', 'alerts_enabled', false);
    expect(lastChatMessage()).toMatch(/now disabled/);
  });

  it('replies with usage and does not touch the variable for an invalid argument', async () => {
    const spy = vi.spyOn(repo, 'setVariable').mockResolvedValue(undefined);
    await step.execute(makeContext(makeEvent({}, ['banana'])), {});
    expect(spy).not.toHaveBeenCalled();
    expect(lastChatMessage()).toBe('Usage: !alerts on|off');
  });
});

describe('stream.set_title', () => {
  const step = actionStepRegistry.get('stream.set_title')!;

  it('passes on the optional title for the vertical stream', async () => {
    const push = vi
      .spyOn(streamTitle, 'pushStreamTitle')
      .mockResolvedValue({ batchId: 'b', updated: ['youtube'], unsupported: [] });
    await step.execute(makeContext(makeEvent()), { title: 'Wide', verticalTitle: ' Tall ' });
    expect(push.mock.calls[0][1]).toEqual({ title: 'Wide', verticalTitle: 'Tall' });
    await step.execute(makeContext(makeEvent()), { title: 'Wide' });
    expect(push.mock.calls[1][1]).toEqual({ title: 'Wide' });
    const long = await step.execute(makeContext(makeEvent()), {
      title: 'Wide',
      verticalTitle: 'x'.repeat(120),
    });
    expect(push.mock.calls[2][1].verticalTitle).toHaveLength(100);
    expect(long.output).toMatchObject({ note: expect.stringContaining('100 characters') });
  });
});
