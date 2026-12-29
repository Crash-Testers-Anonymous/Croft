import type { Database } from '@streamtool/db';
import type { ActionStepContext, StreamEvent } from '@streamtool/shared';
import type { Redis } from 'ioredis';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CommandInfo } from '../../commands.js';
import * as commandsModule from '../../commands.js';
import * as screenModule from '../../games/screen.js';
import * as repo from '../../repo.js';
import { registerBuiltinSteps } from '../builtin.js';
import { actionStepRegistry } from '../registry.js';
import { formatCommandsMessage } from './chat.js';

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

function publishedCommands(): Array<{ target: string; type: string; payload: unknown }> {
  return publish.mock.calls.map((call) => JSON.parse(call[1] as string));
}

function lastChatMessage(): string | undefined {
  const chatCall = publishedCommands()
    .reverse()
    .find((c) => c.type === 'chat.send') as { payload: { message: string } } | undefined;
  return chatCall?.payload.message;
}

function makeCommand(overrides: Partial<CommandInfo> = {}): CommandInfo {
  return {
    actionId: 1,
    actionName: 'test',
    description: null,
    enabled: true,
    command: 'test',
    isRegex: false,
    isComplex: false,
    ...overrides,
  } as CommandInfo;
}

beforeEach(() => {
  publish.mockClear();
  vi.restoreAllMocks();
});

describe('formatCommandsMessage', () => {
  it('returns a placeholder when there are no enabled/named commands', () => {
    expect(formatCommandsMessage([])).toBe('No commands are configured yet.');
  });

  it('lists enabled, named commands sorted alphabetically', () => {
    const message = formatCommandsMessage([
      makeCommand({ command: 'zeta' }),
      makeCommand({ command: 'alpha' }),
    ]);
    expect(message).toBe('Commands: !alpha, !zeta');
  });

  it('omits disabled commands and commands with no literal name', () => {
    const message = formatCommandsMessage([
      makeCommand({ command: 'alpha' }),
      makeCommand({ command: 'disabled', enabled: false }),
      makeCommand({ command: null }),
    ]);
    expect(message).toBe('Commands: !alpha');
  });

  it('truncates and appends a "+N more" suffix once the message would exceed the length limit', () => {
    const commands = Array.from({ length: 200 }, (_, i) => makeCommand({ command: `command${i}` }));
    const message = formatCommandsMessage(commands);
    expect(message).toMatch(/\+\d+ more$/);
    expect(message.length).toBeLessThanOrEqual(450);
  });
});

describe('chat.send', () => {
  const step = actionStepRegistry.get('chat.send')!;

  it('publishes a chat.send command to the triggering event platform', async () => {
    await step.execute(makeContext(makeEvent()), { message: 'hello' });
    expect(publishedCommands()).toEqual([
      { target: 'twitch', type: 'chat.send', payload: { message: 'hello' } },
    ]);
  });

  it('fans out to all connected platforms when platform is "all"', async () => {
    await step.execute(makeContext(makeEvent()), { message: 'hi', platform: 'all' });
    const targets = publishedCommands().map((c) => c.target);
    expect(targets.sort()).toEqual(['kick', 'tiktok', 'twitch', 'youtube']);
  });
});

describe('discord.reply', () => {
  const step = actionStepRegistry.get('discord.reply')!;

  it('replies into the triggering Discord channel', async () => {
    await step.execute(makeContext(makeEvent({ platform: 'discord', data: { channelId: 'c1' } })), {
      message: 'pong',
    });
    expect(publishedCommands()).toEqual([
      {
        target: 'integrations',
        type: 'discord.send',
        payload: { message: 'pong', channelId: 'c1' },
      },
    ]);
  });

  it('no-ops on a non-Discord triggering event', async () => {
    const result = await step.execute(makeContext(makeEvent({ platform: 'twitch' })), {
      message: 'pong',
    });
    expect(result).toEqual({ ok: true });
    expect(publish).not.toHaveBeenCalled();
  });

  it('errors when the Discord event is missing a channelId', async () => {
    const result = await step.execute(makeContext(makeEvent({ platform: 'discord', data: {} })), {
      message: 'pong',
    });
    expect(result).toEqual({ ok: false, error: expect.stringContaining('channelId') });
  });
});

describe('chat.help', () => {
  const step = actionStepRegistry.get('chat.help')!;

  it('derives and sends the command list from listCommands', async () => {
    vi.spyOn(screenModule, 'actionsOfGamesThatAreOff').mockResolvedValue(new Set());
    vi.spyOn(commandsModule, 'listCommands').mockResolvedValue([
      makeCommand({ command: 'discord' }),
    ]);
    const result = await step.execute(makeContext(makeEvent()), {});
    expect(lastChatMessage()).toBe('Commands: !discord');
    expect(result).toEqual({ ok: true, output: { message: 'Commands: !discord' } });
  });
});

describe('permit.grant', () => {
  const step = actionStepRegistry.get('permit.grant')!;

  it('grants a one-time link permit to a known chatter', async () => {
    vi.spyOn(repo, 'findLoyaltyAccountByUsername').mockResolvedValue({
      id: 1,
      platform: 'twitch',
      userId: 'u2',
      username: 'otherviewer',
      balance: 0,
      updatedAt: new Date(),
    });
    vi.spyOn(repo, 'setVariable').mockResolvedValue(undefined);
    const result = await step.execute(makeContext(makeEvent({}, ['otherviewer'])), {});
    expect(repo.setVariable).toHaveBeenCalledWith(fakeDb, 'user', 'link_permit', true, 'u2');
    expect(lastChatMessage()).toBe('otherviewer may post one link.');
    expect(result).toEqual({ ok: true, output: { userId: 'u2' } });
  });

  it('strips a leading @ from the target username', async () => {
    vi.spyOn(repo, 'findLoyaltyAccountByUsername').mockResolvedValue({
      id: 1,
      platform: 'twitch',
      userId: 'u2',
      username: 'otherviewer',
      balance: 0,
      updatedAt: new Date(),
    });
    vi.spyOn(repo, 'setVariable').mockResolvedValue(undefined);
    await step.execute(makeContext(makeEvent({}, ['@otherviewer'])), {});
    expect(repo.findLoyaltyAccountByUsername).toHaveBeenCalledWith(fakeDb, 'twitch', 'otherviewer');
  });

  it('replies with usage when no target is given', async () => {
    await step.execute(makeContext(makeEvent({}, [])), {});
    expect(lastChatMessage()).toBe('Usage: !permit <user>');
  });

  it('reports when the target has never chatted (no loyalty account yet)', async () => {
    vi.spyOn(repo, 'findLoyaltyAccountByUsername').mockResolvedValue(null);
    await step.execute(makeContext(makeEvent({}, ['ghost'])), {});
    expect(lastChatMessage()).toBe("ghost hasn't chatted yet — can't permit them.");
  });
});

describe('chat.link_guard', () => {
  const step = actionStepRegistry.get('chat.link_guard')!;

  it('ignores messages with no link', async () => {
    const result = await step.execute(
      makeContext(makeEvent({ data: { text: 'no links here' } })),
      {},
    );
    expect(result).toEqual({ ok: true });
    expect(publish).not.toHaveBeenCalled();
  });

  it('lets moderators and broadcasters post links unchecked', async () => {
    const result = await step.execute(
      makeContext(
        makeEvent({ data: { text: 'check this http://example.com', userLevel: 'moderator' } }),
      ),
      {},
    );
    expect(result).toEqual({ ok: true });
    expect(publish).not.toHaveBeenCalled();
  });

  it('consumes a one-time permit and lets the link through', async () => {
    vi.spyOn(repo, 'getVariable').mockResolvedValue(true);
    vi.spyOn(repo, 'setVariable').mockResolvedValue(undefined);
    const result = await step.execute(
      makeContext(makeEvent({ data: { text: 'http://example.com' } })),
      {},
    );
    expect(repo.setVariable).toHaveBeenCalledWith(fakeDb, 'user', 'link_permit', false, 'u1');
    expect(result).toEqual({ ok: true, output: { permitted: true } });
    expect(publish).not.toHaveBeenCalled();
  });

  it('deletes the message and warns when an unpermitted viewer posts a link', async () => {
    vi.spyOn(repo, 'getVariable').mockResolvedValue(false);
    const result = await step.execute(
      makeContext(makeEvent({ data: { text: 'http://example.com', messageId: 'm1' } })),
      {},
    );
    const commands = publishedCommands();
    expect(commands).toContainEqual({
      target: 'twitch',
      type: 'mod.delete_message',
      payload: { messageId: 'm1' },
    });
    expect(lastChatMessage()).toMatch(/links aren't allowed/);
    expect(result).toEqual({ ok: true, output: { blocked: true } });
  });

  it('still warns (without a delete command) on a platform with no messageId support', async () => {
    vi.spyOn(repo, 'getVariable').mockResolvedValue(false);
    await step.execute(
      makeContext(makeEvent({ platform: 'tiktok', data: { text: 'http://example.com' } })),
      {},
    );
    expect(publishedCommands().find((c) => c.type === 'mod.delete_message')).toBeUndefined();
    expect(lastChatMessage()).toMatch(/links aren't allowed/);
  });
});
