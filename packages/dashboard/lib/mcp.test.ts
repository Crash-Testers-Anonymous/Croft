import { beforeEach, expect, it, vi } from 'vitest';

const row: { config: Record<string, unknown> | null } = { config: null };
vi.mock('@/lib/db', () => ({
  db: () => ({
    select: () => ({
      from: () => ({ where: async () => (row.config ? [{ config: row.config }] : []) }),
    }),
  }),
}));

const VALID = 'croft_test';
let POST: (request: Request) => Promise<Response>;
beforeEach(async () => {
  vi.resetModules();
  ({ POST } = await import('../app/api/mcp/route'));
  const { hashToken } = await import('./mcp-access');
  row.config = { tokenHash: hashToken(VALID), readOnly: true };
});

const ask = (method: string, params: unknown, token: string | null = VALID) =>
  POST(
    new Request('http://localhost/api/mcp', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    }),
  );
const find = { name: 'find_api', arguments: { query: 'stream title' } };

it('answers nobody without the token, whatever they ask', async () => {
  for (const token of [null, 'wrong', '']) {
    for (const [method, params] of [
      ['tools/list', {}],
      ['tools/call', find],
    ] as const) {
      const res = await ask(method, params, token);
      expect(res.status).toBe(401);
      expect(await res.text()).not.toMatch(/find_api|stream/);
    }
  }
});

it('is off until the owner has made a token', async () => {
  row.config = null;
  expect((await ask('tools/list', {})).status).toBe(401);
});

it('slows guessing down, and never locks the right token out', async () => {
  for (let i = 0; i < 20; i++) await ask('tools/list', {}, 'wrong');
  expect((await ask('tools/list', {}, 'wrong')).status).toBe(429);
  expect((await ask('tools/list', {})).status).toBe(200);
});

it('finds a route, and refuses a change with a token that can only read', async () => {
  const found = await (await ask('tools/call', find)).json();
  expect(found.result.content[0].text).toContain('core POST /stream/title');
  const call = { service: 'core', method: 'POST', path: '/stream/title', body: { title: 'x' } };
  const refused = await (await ask('tools/call', { name: 'call_api', arguments: call })).json();
  expect(JSON.stringify(refused)).toMatch(/isError":true|error/);
});
