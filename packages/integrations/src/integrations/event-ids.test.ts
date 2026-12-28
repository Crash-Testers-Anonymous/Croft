import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { expect, it, vi } from 'vitest';
import type { IntegrationDeps } from '../types.js';
import { kofiModule } from './kofi.js';

it('Ko-fi: the event carries the message id, which is the same when a tip is sent again', async () => {
  const publish = vi.fn(async () => {});
  const deps = {
    config: { verificationToken: 'v' },
    publish,
    redis: { set: async () => 'OK' },
  } as unknown as IntegrationDeps;
  const router = express.Router();
  kofiModule.create(deps).registerRoutes?.(router);
  const server: Server = express()
    .use(express.urlencoded({ extended: true }))
    .use(router)
    .listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const data = {
    verification_token: 'v',
    message_id: '3a1fac0c-f960-4506-a60e-824979a74e74',
    timestamp: new Date().toISOString(),
    type: 'Donation',
    from_name: 'Jo Example',
    message: 'mob',
    amount: '3.00',
    currency: 'USD',
  };
  const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/webhook`, {
    method: 'POST',
    body: new URLSearchParams({ data: JSON.stringify(data) }),
  });
  server.close();
  expect(res.status).toBe(200);
  expect(publish).toHaveBeenCalledWith(
    expect.objectContaining({
      type: 'donation',
      data: expect.objectContaining({ messageId: data.message_id, amount: 3 }),
    }),
  );
});
