/** A song requested on the viewer website is played, like one from chat. */
import express from 'express';
import { beforeEach, expect, it, vi } from 'vitest';

const { published, addSongRequest } = vi.hoisted(() => ({
  published: [] as unknown[],
  addSongRequest: vi.fn(),
}));
vi.mock('../redis.js', () => ({
  publishCommand: async (_p: unknown, command: unknown) => published.push(command),
  tryAcquireCooldown: async () => true,
}));
vi.mock('../repo.js', () => ({ addSongRequest, listSongQueue: vi.fn() }));

import { registerSongQueueRoutes } from './songqueue.js';

async function request(query: string) {
  const app = express().use(express.json());
  registerSongQueueRoutes(app, { db: {}, publisher: {} } as never);
  const server = app.listen(0);
  const { port } = server.address() as { port: number };
  const res = await fetch(`http://127.0.0.1:${port}/songqueue`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ platform: 'twitch', userId: 'u', username: 'ann', query }),
  });
  server.close();
  return res.status;
}

beforeEach(() => {
  published.length = 0;
  addSongRequest.mockReset();
});

it('plays it, and tells the player which request it is', async () => {
  addSongRequest.mockResolvedValue({ ok: true, position: 1, id: 7 });
  const url = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ';
  expect(await request(url)).toBe(201);
  expect(published).toEqual([
    {
      target: 'tts',
      type: 'media.play',
      payload: { url, songRequestId: 7, from: expect.anything() },
    },
  ]);
});

it('plays nothing without the points, and takes none for something that is no YouTube link', async () => {
  addSongRequest.mockResolvedValue({ ok: false, error: 'Insufficient points.' });
  expect(await request('https://youtu.be/dQw4w9WgXcQ')).toBe(400);
  addSongRequest.mockClear();
  expect(await request('some song')).toBe(400);
  expect(addSongRequest).not.toHaveBeenCalled();
  expect(published).toEqual([]);
});
