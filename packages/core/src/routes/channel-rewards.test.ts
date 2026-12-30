import type { AddressInfo } from 'node:net';
import express from 'express';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { fakeTwitch } from '../twitch-tools/test-fakes.js';
import { httpTwitchTools } from '../twitch-tools/twitch-api.js';
import { registerTwitchToolRoutes } from './twitch-tools.js';

const twitch = fakeTwitch();
let url: string;
let close: () => void;

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  registerTwitchToolRoutes(app, { twitch, hasScope: async () => true } as never);
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/channel-rewards`;
  close = () => server.close();
});
afterAll(() => close());

const send = (method: string, path: string, body: unknown) =>
  fetch(url + path, {
    method,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });

it('makes a reward hidden and self-completing unless told otherwise', async () => {
  twitch.createReward.mockResolvedValue({ id: 1 });
  expect((await send('POST', '', { title: ' Airhorn ', cost: 300 })).status).toBe(200);
  expect(twitch.createReward).toHaveBeenCalledWith({
    title: 'Airhorn',
    cost: 300,
    enabled: false,
    cooldownSeconds: 0,
    autoFulfill: true,
  });
});

it('refuses what Twitch would not take, in plain words', async () => {
  twitch.createReward.mockClear();
  const res = await send('POST', '', { title: 'Airhorn', cost: 0 });
  expect(res.status).toBe(400);
  expect(await res.json()).toEqual({ error: 'It has to cost at least 1 point.' });
  expect((await send('PUT', '/1', {})).status).toBe(409);
  expect(twitch.createReward).not.toHaveBeenCalled();
});

it('asks the twitch service at /rewards, not under /tools', async () => {
  const asked: string[] = [];
  const tools = httpTwitchTools('http://twitch', 'x', (async (to: string, init: RequestInit) => {
    asked.push(`${init.method} ${to}`);
    return init.method === 'DELETE' ? new Response(null, { status: 204 }) : Response.json({});
  }) as never);
  await tools.setRewardEnabled(3, true);
  await tools.deleteReward(3);
  await tools.cancelRaid();
  expect(asked).toEqual([
    'PUT http://twitch/rewards/3',
    'DELETE http://twitch/rewards/3',
    'DELETE http://twitch/tools/raid',
  ]);
});
