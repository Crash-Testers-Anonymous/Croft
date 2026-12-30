import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.stubEnv('SERVICE_TOKEN', 'test-token');
const { createHttpApp } = await import('./http.js');

const made = {
  id: 'r1',
  title: 'Airhorn',
  cost: 300,
  prompt: '',
  isEnabled: false,
  backgroundColor: '#FF4FD8',
  userInputRequired: false,
};
const createCustomReward = vi.fn().mockResolvedValue(made);
const values = vi.fn((row: unknown) => ({
  returning: async () => [{ id: 1, ...(row as object) }],
}));

describe('channel-point rewards', () => {
  let post: (body: unknown) => Promise<Response>;
  let close: () => void;

  beforeAll(async () => {
    const app = createHttpApp({
      db: { insert: () => ({ values }) },
      broadcasterId: '1',
      api: { channelPoints: { createCustomReward } },
    } as never);
    const server = app.listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/rewards`;
    post = (body) =>
      fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: 'Bearer test-token' },
        body: JSON.stringify(body),
      });
    close = () => server.close();
  });
  afterAll(() => close());

  it('makes a hidden reward with a cooldown that completes by itself', async () => {
    const res = await post({
      title: 'Airhorn',
      cost: 300,
      enabled: false,
      cooldownSeconds: 60,
      autoFulfill: true,
    });
    expect(res.status).toBe(201);
    expect(createCustomReward).toHaveBeenCalledWith(
      '1',
      expect.objectContaining({ isEnabled: false, globalCooldown: 60, autoFulfill: true }),
    );
    expect(await res.json()).toMatchObject({ id: 1, rewardId: 'r1', enabled: false });
  });

  it('leaves the cooldown out when there is none', async () => {
    await post({ title: 'Airhorn', cost: 300, cooldownSeconds: 0 });
    expect(createCustomReward.mock.lastCall?.[1].globalCooldown).toBeUndefined();
  });

  it('passes on why Twitch refuses, and stores nothing', async () => {
    values.mockClear();
    createCustomReward.mockRejectedValueOnce(
      Object.assign(new Error('400'), {
        statusCode: 400,
        body: '{"message":"CREATE_CUSTOM_REWARD_DUPLICATE_REWARD"}',
      }),
    );
    const res = await post({ title: 'Airhorn', cost: 300 });
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: 'CREATE_CUSTOM_REWARD_DUPLICATE_REWARD' });
    expect(values).not.toHaveBeenCalled();
  });
});
