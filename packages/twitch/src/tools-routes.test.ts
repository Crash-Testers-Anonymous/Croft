import type { AddressInfo } from 'node:net';
import express from 'express';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { HttpDeps } from './http.js';
import { createToolsRouter, twitchErrorMessage } from './tools-routes.js';

const channels = {
  addVip: vi.fn(),
  checkVipForUser: vi.fn().mockResolvedValue(true),
};
const deps = { api: undefined, broadcasterId: '1' } as unknown as HttpDeps;

describe('tools router', () => {
  let base: string;
  let close: () => void;

  beforeAll(async () => {
    const app = express();
    app.use(express.json());
    app.use('/tools', createToolsRouter(deps));
    const server = app.listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/tools`;
    close = () => server.close();
  });
  afterAll(() => close());

  const addVip = () =>
    fetch(`${base}/vips`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ userId: '7' }),
    });

  it('answers 409 while the streamer account is not connected', async () => {
    expect((await addVip()).status).toBe(409);
  });

  it('passes calls on, and tells a refusal apart from silence', async () => {
    Object.assign(deps, { api: { channels } });
    expect((await addVip()).status).toBe(200);
    expect(channels.addVip).toHaveBeenCalledWith('1', '7');
    expect(await (await fetch(`${base}/vips/7`)).json()).toEqual({ vip: true });

    channels.addVip.mockRejectedValueOnce(
      Object.assign(new Error('409'), { statusCode: 409, body: '{"message":"no VIP slots"}' }),
    );
    const refused = await addVip();
    expect(refused.status).toBe(502);
    expect(await refused.json()).toEqual({ error: 'no VIP slots' });

    channels.addVip.mockRejectedValueOnce(new Error('socket hang up'));
    expect((await addVip()).status).toBe(504);
  });

  it('times out, bans or unbans as asked', async () => {
    const moderation = { banUser: vi.fn(), unbanUser: vi.fn() };
    const asUser = (_id: string, run: (ctx: unknown) => unknown) => run({ moderation });
    Object.assign(deps, { api: { asUser }, moderatorId: '2' });
    const ban = (body: Record<string, unknown>) =>
      fetch(`${base}/ban`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
    await ban({ userId: '7', reason: 'r', durationSeconds: 60 });
    expect(moderation.banUser).toHaveBeenLastCalledWith('1', {
      user: '7',
      duration: 60,
      reason: 'r',
    });
    await ban({ userId: '7' });
    expect(moderation.banUser).toHaveBeenLastCalledWith('1', { user: '7', reason: undefined });
    await fetch(`${base}/ban/7`, { method: 'DELETE' });
    expect(moderation.unbanUser).toHaveBeenCalledWith('1', '7');
  });

  it('falls back to the error text when Twitch sent no message', () => {
    expect(twitchErrorMessage(new Error('boom'))).toBe('boom');
    expect(twitchErrorMessage(null)).toBe('Twitch request failed');
  });
});
