/** A webhook of an integration that is switched off takes nothing in, without a restart. */
import { expect, it, vi } from 'vitest';
import { createHttpApp } from './http.js';
import type { LoadedIntegration } from './registry.js';

it('answers 404 while the integration is off', async () => {
  const received = vi.fn();
  const integration = {
    name: 'kofi',
    commandTypes: [],
    enabled: false,
    configRef: {},
    instance: {
      registerRoutes: (router: { post: (path: string, handler: unknown) => void }) =>
        router.post('/webhook', (_req: unknown, res: { json: (body: unknown) => void }) => {
          received();
          res.json({ ok: true });
        }),
    },
  } as unknown as LoadedIntegration;
  const server = createHttpApp([integration], {} as never, 'token', {} as never).listen(0);
  const { port } = server.address() as { port: number };
  const send = async () =>
    (await fetch(`http://127.0.0.1:${port}/integrations/kofi/webhook`, { method: 'POST' })).status;

  expect(await send()).toBe(404);
  expect(received).not.toHaveBeenCalled();
  integration.enabled = true;
  expect(await send()).toBe(200);
  server.close();
});
