import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';

vi.mock('./config.js', () => ({ OVERLAYS_TOKEN: 'secret-token' }));
const { outsideNeedsToken } = await import('./outside.js');

let server: Server;
let base: string;
beforeAll(async () => {
  const app = express();
  app.use(outsideNeedsToken);
  app.use((_req, res) => res.send('ok'));
  server = app.listen(0, '127.0.0.1');
  await new Promise((done) => server.once('listening', done));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => server.close());

const get = (path: string, headers: Record<string, string> = {}, method = 'GET') =>
  fetch(base + path, { headers, method });
const outside = { 'x-croft-outside': '1' };

it('answers the services next to it as before', async () => {
  expect((await get('/overlays/settings')).status).toBe(200);
});

it('answers nobody outside without the token, however they came', async () => {
  for (const headers of [outside, { 'x-forwarded-for': '1.2.3.4' }]) {
    expect((await get('/overlays/settings', headers)).status).toBe(401);
    expect((await get('/overlays/boss?token=wrong', headers)).status).toBe(401);
    const cookie = { cookie: 'croft_overlays=secret-token' };
    expect((await get('/overlays/settings', { ...headers, ...cookie })).status).toBe(401);
  }
});

it('lets the page of an overlay load the rest with a cookie that is not the token', async () => {
  const page = await get('/overlays/boss?token=secret-token', {
    ...outside,
    'x-forwarded-proto': 'https',
  });
  expect(page.status).toBe(200);
  const set = page.headers.get('set-cookie') as string;
  expect(set).toMatch(/HttpOnly/);
  expect(set).toMatch(/Secure/);
  expect(set).not.toContain('secret-token');
  const cookie = `other=1; ${set.split(';')[0]}`;
  expect((await get('/games.css', { ...outside, cookie })).status).toBe(200);
});

it('leaves music players to their own token', async () => {
  expect((await get('/now-playing/track', outside, 'POST')).status).toBe(200);
  expect((await get('/now-playing/track', outside)).status).toBe(401);
});
