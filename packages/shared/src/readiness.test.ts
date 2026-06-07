import { describe, expect, it, vi } from 'vitest';
import { createReadinessHandler } from './readiness.js';

function fakeRes() {
  const res = {
    statusCode: 0,
    body: undefined as unknown,
    status(code: number) {
      res.statusCode = code;
      return res;
    },
    json(body: unknown) {
      res.body = body;
      return res;
    },
  };
  return res;
}

describe('createReadinessHandler', () => {
  it('returns 200 when every check succeeds', async () => {
    const handler = createReadinessHandler([
      { name: 'postgres', check: () => Promise.resolve() },
      { name: 'redis', check: () => Promise.resolve() },
    ]);
    const res = fakeRes();
    await handler({}, res);
    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({ status: 'ok' });
  });

  it('returns 503 when a required check fails', async () => {
    const handler = createReadinessHandler([
      { name: 'postgres', check: () => Promise.reject(new Error('connection refused')) },
      { name: 'redis', check: () => Promise.resolve() },
    ]);
    const res = fakeRes();
    await handler({}, res);
    expect(res.statusCode).toBe(503);
    expect(res.body).toMatchObject({
      status: 'not ready',
      checks: [
        { name: 'postgres', ok: false, required: true, error: 'connection refused' },
        { name: 'redis', ok: true, required: true },
      ],
    });
  });

  it('reports a failing optional check without flipping the overall status to not-ready', async () => {
    const handler = createReadinessHandler([
      { name: 'postgres', check: () => Promise.resolve() },
      {
        name: 'some-platform-api',
        required: false,
        check: () => Promise.reject(new Error('unreachable')),
      },
    ]);
    const res = fakeRes();
    await handler({}, res);
    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({
      status: 'ok',
      checks: [
        { name: 'postgres', ok: true },
        { name: 'some-platform-api', ok: false, required: false },
      ],
    });
  });

  it('times out a hung check instead of waiting forever', async () => {
    vi.useFakeTimers();
    const handler = createReadinessHandler(
      [{ name: 'postgres', check: () => new Promise(() => {}) }],
      50,
    );
    const res = fakeRes();
    const pending = handler({}, res);
    await vi.advanceTimersByTimeAsync(60);
    await pending;
    expect(res.statusCode).toBe(503);
    expect((res.body as { checks: Array<{ error?: string }> }).checks[0].error).toMatch(
      /timed out/,
    );
    vi.useRealTimers();
  });
});
