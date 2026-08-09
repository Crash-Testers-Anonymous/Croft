import type { Database } from '@streamtool/db';
import { COMMANDS_CHANNEL, type OutboundCommand } from '@streamtool/shared';
import type { Redis } from 'ioredis';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as api from './api.js';
import type { KickAccount } from './auth.js';
import { handleCommand, subscribeToCommands } from './commands.js';

vi.mock('./api.js', () => ({ sendChatMessage: vi.fn() }));

const account: KickAccount = {
  id: 1,
  role: 'streamer',
  clientId: 'cid',
  clientSecret: 'secret',
  accessToken: 'at',
  refreshToken: 'rt',
  externalUserId: '123',
  username: 'streamer',
};

beforeEach(() => {
  vi.clearAllMocks();
});

describe('handleCommand', () => {
  it('sends a chat.send command through the Kick API', async () => {
    await handleCommand(
      { target: 'kick', type: 'chat.send', payload: { message: 'hi chat' } } as OutboundCommand,
      { db: {} as Database, broadcasterUserId: '123', account },
    );
    expect(api.sendChatMessage).toHaveBeenCalledWith({} as Database, account, '123', 'hi chat');
  });

  it('ignores command types Kick does not support', async () => {
    await handleCommand({ target: 'kick', type: 'mod.timeout', payload: {} } as OutboundCommand, {
      db: {} as Database,
      broadcasterUserId: '123',
      account,
    });
    expect(api.sendChatMessage).not.toHaveBeenCalled();
  });
});

describe('subscribeToCommands', () => {
  function fakeSubscriber() {
    const handlers: Record<string, (channel: string, message: string) => void> = {};
    return {
      subscribe: vi.fn((_channel: string, cb: (err: Error | null) => void) => cb(null)),
      on: vi.fn((event: string, cb: (channel: string, message: string) => void) => {
        handlers[event] = cb;
      }),
      emit: (channel: string, message: string) => handlers.message?.(channel, message),
    } as unknown as Redis & { emit: (channel: string, message: string) => void };
  }

  it('dispatches a well-formed command targeting kick', async () => {
    const subscriber = fakeSubscriber();
    subscribeToCommands(subscriber, { db: {} as Database, broadcasterUserId: '123', account });
    subscriber.emit(
      COMMANDS_CHANNEL,
      JSON.stringify({ target: 'kick', type: 'chat.send', payload: { message: 'hey' } }),
    );
    await vi.waitFor(() => expect(api.sendChatMessage).toHaveBeenCalled());
  });

  it('ignores commands targeting a different platform', async () => {
    const subscriber = fakeSubscriber();
    subscribeToCommands(subscriber, { db: {} as Database, broadcasterUserId: '123', account });
    subscriber.emit(
      COMMANDS_CHANNEL,
      JSON.stringify({ target: 'twitch', type: 'chat.send', payload: { message: 'hey' } }),
    );
    expect(api.sendChatMessage).not.toHaveBeenCalled();
  });

  it('does not throw on malformed JSON', () => {
    const subscriber = fakeSubscriber();
    subscribeToCommands(subscriber, { db: {} as Database, broadcasterUserId: '123', account });
    expect(() => subscriber.emit(COMMANDS_CHANNEL, 'not json')).not.toThrow();
  });

  it('does not throw on a valid-JSON non-object payload', () => {
    const subscriber = fakeSubscriber();
    subscribeToCommands(subscriber, { db: {} as Database, broadcasterUserId: '123', account });
    expect(() => subscriber.emit(COMMANDS_CHANNEL, '"just a string"')).not.toThrow();
    expect(() => subscriber.emit(COMMANDS_CHANNEL, '42')).not.toThrow();
    expect(() => subscriber.emit(COMMANDS_CHANNEL, '[]')).not.toThrow();
  });
});
