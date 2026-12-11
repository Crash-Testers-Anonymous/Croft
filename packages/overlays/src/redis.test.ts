/**
 * Regression: /ready PINGed the events consumer connection, which sits in XREADGROUP ... BLOCK
 * for up to blockMs (5 s), so the PING queued behind it and the 3 s readiness timeout fired on
 * every probe -- the pod never went ready. The readiness check needs its own connection.
 */
import { describe, expect, it, vi } from 'vitest';

vi.mock('ioredis', () => ({
  Redis: vi.fn(function (this: { url: string }, url: string) {
    this.url = url;
  }),
}));

describe('createRedisClients', () => {
  it('gives the readiness check a connection the blocking events consumer never uses', async () => {
    const { createRedisClients } = await import('./redis.js');
    const clients = createRedisClients('redis://example:6379');
    expect(clients.healthRedis).toBeDefined();
    expect(clients.healthRedis).not.toBe(clients.eventsConsumerRedis);
    expect(clients.healthRedis).not.toBe(clients.commandsSubscriber);
  });
});
