import { createHash } from 'node:crypto';
import type { Server } from 'node:http';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createHttpApp } from '../http.js';
import type { LoadedIntegration } from '../registry.js';
import type { IntegrationDeps, RunningIntegration } from '../types.js';
import { heartRateModule } from './heartrate.js';

const keyHash = createHash('sha256').update('right').digest('hex');
let publish: ReturnType<typeof vi.fn>;
let instance: RunningIntegration;
let server: Server;
let config: { keyHash?: string };

beforeEach(() => {
  publish = vi.fn(async () => {});
  config = { keyHash };
  instance = heartRateModule.create({ config, publish } as unknown as IntegrationDeps);
  const loaded = { name: 'heartrate', enabled: true, instance } as unknown as LoadedIntegration;
  server = createHttpApp([loaded], {} as never, 'service', {} as never).listen(0);
});
afterEach(() => {
  vi.restoreAllMocks();
  server.close();
});

async function send(body: unknown, key = 'right') {
  const { port } = server.address() as { port: number };
  const res = await fetch(`http://127.0.0.1:${port}/integrations/heartrate/webhook`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
    body: JSON.stringify(body),
  });
  return res.status;
}

it('passes the heart rate on, and says it is connected', async () => {
  expect(instance.isConnected()).toBe(false);
  expect(await send({ bpm: 92 })).toBe(200);
  expect(publish).toHaveBeenCalledWith(
    expect.objectContaining({ type: 'heartrate.update', data: { bpm: 92 } }),
  );
  expect(instance.isConnected()).toBe(true);
  const later = Date.now() + 16_000;
  vi.spyOn(Date, 'now').mockReturnValue(later);
  expect(instance.isConnected()).toBe(false);
});

it('takes nothing without the right key', async () => {
  expect(await send({ bpm: 92 }, 'wrong')).toBe(401);
  config.keyHash = undefined;
  expect(await send({ bpm: 92 })).toBe(401);
  expect(publish).not.toHaveBeenCalled();
});

it('lets the app check its key without a heart rate', async () => {
  expect(await send({})).toBe(200);
  expect(publish).not.toHaveBeenCalled();
});

it.each([0, 19, 251, 92.5, '92', null])('refuses %s', async (bpm) => {
  expect(await send({ bpm })).toBe(400);
  expect(publish).not.toHaveBeenCalled();
});

it('passes on one a second at most', async () => {
  await send({ bpm: 92 });
  await send({ bpm: 93 });
  expect(publish).toHaveBeenCalledTimes(1);
});
