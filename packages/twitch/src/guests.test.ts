import type { ApiClient } from '@twurple/api';
import { describe, expect, it, vi } from 'vitest';
import { settleRedemption } from './api.js';
import { chatDraft } from './chat.js';
import { handleCommand } from './commands.js';
import { GuestChannels, guestDraft } from './guests.js';

const message = { id: 'm1', bits: 100, userInfo: { userId: '9', displayName: 'Vee', isMod: true } };

describe('guest chat', () => {
  it('marks every event with the guest it came from', () => {
    const draft = guestDraft({ id: 4, login: 'friend' }, chatDraft('vee', '!effect mob', message));
    expect(draft).toMatchObject({
      type: 'chat.command',
      channel: { kind: 'guest', guestId: 4, login: 'friend' },
      data: { command: 'effect', args: ['mob'], bits: 100, userLevel: 'moderator' },
    });
  });
  it('keeps our own chat without a channel', () => {
    expect(chatDraft('vee', 'hi', message)).not.toHaveProperty('channel');
  });
  it('talks only in the chat of a guest of this session', async () => {
    const own = vi.fn();
    const reply = vi.fn();
    const guests = Object.assign(Object.create(GuestChannels.prototype), {
      channelFor: async (id: number) => (id === 4 ? 'friend' : null),
      replies: { say: reply },
    });
    const deps = { chat: { say: own }, guests } as never;
    const send = (guestId: number) =>
      handleCommand(
        { target: 'twitch', type: 'guest.chat.send', payload: { guestId, message: 'hi' } },
        deps,
      );
    await send(5);
    expect(reply).not.toHaveBeenCalled();
    await send(4);
    expect(reply).toHaveBeenCalledWith('friend', 'hi');
    expect(own).not.toHaveBeenCalled(); // never over the connection of our own chat
  });
});

describe('settleRedemption', () => {
  const api = (error: object | null, now?: object | null) =>
    ({
      channelPoints: {
        updateRedemptionStatusByIds: async () => {
          if (error) throw error;
        },
        getRedemptionById: async () => now ?? null,
      },
    }) as unknown as ApiClient;
  const cancel = (client: ApiClient) => settleRedemption(client, 'b', 'r', 'x', 'CANCELED');

  it('is ok when Twitch did it, now or on an earlier try', async () => {
    expect(await cancel(api(null))).toEqual({ ok: true });
    const again = api({ statusCode: 400 }, { isCanceled: true, isFulfilled: false });
    expect(await cancel(again)).toEqual({ ok: true });
  });
  it('is refused when it cannot be done, e.g. already fulfilled or not our reward', async () => {
    const fulfilled = api({ statusCode: 400 }, { isCanceled: false, isFulfilled: true });
    expect(await cancel(fulfilled)).toEqual({ ok: false, error: 'refused' });
    expect(await cancel(api({ statusCode: 403 }))).toEqual({ ok: false, error: 'refused' });
    expect(await cancel(api({ statusCode: 404 }))).toEqual({ ok: false, error: 'refused' });
  });
  it('says so when the permission is missing, without asking Twitch', async () => {
    const update = vi.fn();
    const stored: string[] = [];
    const redis = {
      set: async (_key: string, value: string) => {
        stored.push(value);
        return 'OK';
      },
      publish: async () => 1,
    };
    const deps = {
      redis,
      api: { channelPoints: { updateRedemptionStatusByIds: update } },
      hasScope: (scope: string) => scope !== 'channel:manage:redemptions',
    } as never;
    const payload = { opId: 'o', status: 'CANCELED', rewardId: 'r', redemptionId: 'x' };
    await handleCommand({ target: 'twitch', type: 'twitch.redemption.update', payload }, deps);
    expect(JSON.parse(stored.at(-1) ?? '')).toMatchObject({ ok: false, error: 'no permission' });
    expect(update).not.toHaveBeenCalled();
    expect(await cancel(api({ statusCode: 401 }))).toEqual({ ok: false, error: 'no permission' });
  });
  it('throws when Twitch is away, so it is tried again instead of paid twice', async () => {
    for (const error of [{ statusCode: 503 }, { statusCode: 429 }, new Error('network')]) {
      await expect(cancel(api(error))).rejects.toBe(error);
    }
  });
});
