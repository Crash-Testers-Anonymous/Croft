/**
 * kick.ts's webhook signature verification (verifySignature) and inbound
 * payload normalization for chat/follow/subscribe/gift-sub, exercised by
 * capturing the registered POST handler directly (same style as
 * patreon.test.ts's focused unit tests) rather than spinning up a real
 * Express app/supertest. Every event-type string/field name tested here is
 * this module's own best-effort guess, not a confirmed Kick payload — see
 * kick.ts's file header for the full list of `// UNVERIFIED:` items.
 */
import { createHmac } from 'node:crypto';
import type { Request, Response, Router } from 'express';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { IntegrationDeps } from '../types.js';

// asyncHandler's real implementation returns a synchronous (req, res, next) => void wrapper that
// fires fn(req, res).catch(next) without returning that promise to the caller — fine in a real
// Express app (Express doesn't await handlers either), but it means a test that captures and
// calls the wrapped handler directly can't `await` it to know when the async work inside has
// finished. Overriding asyncHandler here to return `fn` unwrapped lets registerRoutes's captured
// handler be awaited directly, same effect as if Express had awaited it for us.
vi.mock('@streamtool/shared', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@streamtool/shared')>();
  return { ...actual, asyncHandler: (fn: unknown) => fn };
});

const { kickModule, verifySignature } = await import('./kick.js');

const SECRET = ['fake', 'kick', 'webhook', 'secret'].join('-');

function fakeReq(
  rawBody: string,
  headers: Record<string, string | undefined>,
  body?: unknown,
): Request {
  return {
    header: (name: string) => headers[name.toLowerCase()],
    rawBody: Buffer.from(rawBody),
    body: body ?? JSON.parse(rawBody),
  } as unknown as Request;
}

function signOf(body: string, secret = SECRET): string {
  return createHmac('sha256', secret).update(body).digest('hex');
}

describe('verifySignature (Kick webhook signature — UNVERIFIED stand-in mechanism)', () => {
  it('accepts a correctly signed payload', () => {
    const body = JSON.stringify({ hello: 'world' });
    const req = fakeReq(body, { 'kick-signature': signOf(body) });
    expect(verifySignature(req, SECRET)).toBe(true);
  });

  it('rejects a tampered payload', () => {
    const originalBody = JSON.stringify({ amount: 1 });
    const tamperedBody = JSON.stringify({ amount: 100000 });
    const req = fakeReq(tamperedBody, { 'kick-signature': signOf(originalBody) });
    expect(verifySignature(req, SECRET)).toBe(false);
  });

  it('rejects when signed with the wrong secret', () => {
    const body = JSON.stringify({ hello: 'world' });
    const req = fakeReq(body, { 'kick-signature': signOf(body, 'wrong-secret') });
    expect(verifySignature(req, SECRET)).toBe(false);
  });

  it('rejects a missing signature header', () => {
    const body = JSON.stringify({ hello: 'world' });
    const req = fakeReq(body, {});
    expect(verifySignature(req, SECRET)).toBe(false);
  });
});

describe('kickModule webhook normalization', () => {
  let capturedHandler: (req: Request, res: Response) => Promise<void>;
  let publish: ReturnType<typeof vi.fn>;
  let redisSet: ReturnType<typeof vi.fn>;

  function deps(config: Record<string, unknown>): IntegrationDeps {
    publish = vi.fn().mockResolvedValue(undefined);
    redisSet = vi.fn().mockResolvedValue('OK'); // 'OK' => not a duplicate (SET NX succeeded)
    return {
      db: {} as IntegrationDeps['db'],
      config,
      publish,
      redis: { set: redisSet } as unknown as IntegrationDeps['redis'],
    };
  }

  function registerAndCapture(config: Record<string, unknown>) {
    const instance = kickModule.create(deps(config));
    const router = {
      post: (_path: string, handler: (req: Request, res: Response) => Promise<void>) => {
        capturedHandler = handler;
      },
    } as unknown as Router;
    instance.registerRoutes?.(router);
    return instance;
  }

  function fakeRes() {
    const res: Partial<Response> & { statusCode?: number; body?: unknown } = {};
    res.status = vi.fn((code: number) => {
      res.statusCode = code;
      return res as Response;
    });
    res.json = vi.fn((body: unknown) => {
      res.body = body;
      return res as Response;
    });
    return res as Response & { statusCode?: number; body?: unknown };
  }

  async function send(
    eventType: string,
    payload: Record<string, unknown>,
    extraHeaders: Record<string, string | undefined> = {},
  ) {
    const rawBody = JSON.stringify(payload);
    const req = fakeReq(rawBody, {
      'kick-signature': signOf(rawBody),
      'kick-event-type': eventType,
      ...extraHeaders,
    });
    const res = fakeRes();
    await capturedHandler(req, res);
    return res;
  }

  beforeEach(() => {
    registerAndCapture({ webhookSecret: SECRET });
  });

  it('normalizes a chat message with no "!" prefix to chat.message', async () => {
    const res = await send('chat.message.sent', {
      sender: { id: 123, username: 'viewer1' },
      content: 'hello there',
    });

    expect(res.statusCode).toBe(200);
    expect(publish).toHaveBeenCalledWith(
      expect.objectContaining({
        platform: 'kick',
        type: 'chat.message',
        source: expect.objectContaining({ userId: 'kick:123', username: 'viewer1' }),
        data: { text: 'hello there' },
      }),
    );
  });

  it('normalizes a "!"-prefixed chat message to chat.command with command/args split', async () => {
    const res = await send('chat.message.sent', {
      sender: { id: 456, username: 'commander' },
      content: '!so someviewer extra',
    });

    expect(res.statusCode).toBe(200);
    expect(publish).toHaveBeenCalledWith(
      expect.objectContaining({
        platform: 'kick',
        type: 'chat.command',
        data: { command: 'so', args: ['someviewer', 'extra'], rawText: '!so someviewer extra' },
      }),
    );
  });

  it('normalizes channel.followed to a follow StreamEvent', async () => {
    const res = await send('channel.followed', {
      follower: { id: 789, username: 'new_follower' },
    });

    expect(res.statusCode).toBe(200);
    expect(publish).toHaveBeenCalledWith(
      expect.objectContaining({
        platform: 'kick',
        type: 'follow',
        source: expect.objectContaining({ userId: 'kick:789', username: 'new_follower' }),
      }),
    );
  });

  it('normalizes channel.subscription.new to subscribe', async () => {
    const res = await send('channel.subscription.new', {
      subscriber: { id: 1, username: 'sub1' },
    });

    expect(res.statusCode).toBe(200);
    expect(publish).toHaveBeenCalledWith(
      expect.objectContaining({ platform: 'kick', type: 'subscribe' }),
    );
  });

  it('normalizes a multi-month channel.subscription.renewal to subscribe.milestone', async () => {
    const res = await send('channel.subscription.renewal', {
      subscriber: { id: 1, username: 'sub1' },
      months: 6,
    });

    expect(res.statusCode).toBe(200);
    expect(publish).toHaveBeenCalledWith(
      expect.objectContaining({ platform: 'kick', type: 'subscribe.milestone' }),
    );
  });

  it('normalizes channel.subscription.gifts to subscribe.gift, sourced from the gifter', async () => {
    const res = await send('channel.subscription.gifts', {
      gifter: { id: 5, username: 'generous_gifter' },
      giftees: [{ id: 6 }, { id: 7 }],
    });

    expect(res.statusCode).toBe(200);
    expect(publish).toHaveBeenCalledWith(
      expect.objectContaining({
        platform: 'kick',
        type: 'subscribe.gift',
        source: expect.objectContaining({ username: 'generous_gifter' }),
        data: { count: 2 },
      }),
    );
  });

  it('rejects an invalid signature with 401 and does not publish', async () => {
    const rawBody = JSON.stringify({ sender: { id: 1 }, content: 'hi' });
    const req = fakeReq(rawBody, {
      'kick-signature': 'not-a-real-signature',
      'kick-event-type': 'chat.message.sent',
    });
    const res = fakeRes();
    await capturedHandler(req, res);

    expect(res.statusCode).toBe(401);
    expect(publish).not.toHaveBeenCalled();
  });

  it('ignores an unrecognized event type with 202 and does not publish', async () => {
    const res = await send('some.unknown.event', { foo: 'bar' });
    expect(res.statusCode).toBe(202);
    expect(publish).not.toHaveBeenCalled();
  });

  it('deduplicates a retried delivery using the kick-event-message-id header', async () => {
    redisSet.mockResolvedValueOnce('OK').mockResolvedValueOnce(null); // second call: already seen
    const payload = { sender: { id: 1, username: 'v' }, content: 'hi' };
    await send('chat.message.sent', payload, { 'kick-event-message-id': 'delivery-1' });
    const res2 = await send('chat.message.sent', payload, {
      'kick-event-message-id': 'delivery-1',
    });

    expect(publish).toHaveBeenCalledTimes(1);
    expect(res2.statusCode).toBe(200);
    expect(res2.body).toEqual({ ok: true, duplicate: true });
  });
});
