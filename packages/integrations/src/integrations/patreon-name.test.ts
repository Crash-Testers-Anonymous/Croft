import { createHmac } from 'node:crypto';
import express, { Router } from 'express';
import { describe, expect, it, vi } from 'vitest';
import { patreonModule } from './patreon.js';

vi.mock('../webhook-dedupe.js', () => ({ isDuplicateDelivery: async () => false }));

describe('patreon alerts', () => {
  it('publish the first name only', async () => {
    const publish = vi.fn(async () => {});
    const router = Router();
    patreonModule
      .create({ config: { webhookSecret: 's' }, publish, redis: {} } as never)
      .registerRoutes?.(router);
    const app = express();
    app.use(
      express.json({
        verify: (req, _res, buf) => {
          (req as unknown as { rawBody: Buffer }).rawBody = buf;
        },
      }),
    );
    app.use(router);
    const server = app.listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    const body = JSON.stringify({
      data: { attributes: {}, relationships: { patron: { data: { id: '7' } } } },
      included: [{ type: 'user', id: '7', attributes: { full_name: 'Firstname Surname' } }],
    });
    const { port } = server.address() as { port: number };
    const res = await fetch(`http://127.0.0.1:${port}/webhook`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-patreon-event': 'members:pledge:create',
        'x-patreon-signature': createHmac('md5', 's').update(body).digest('hex'),
      },
      body,
    });
    server.close();
    expect(res.status).toBe(200);
    expect(publish).toHaveBeenCalledWith(
      expect.objectContaining({
        source: { userId: '7', username: 'Firstname', displayName: 'Firstname' },
      }),
    );
  });
});
