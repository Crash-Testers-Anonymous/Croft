/**
 * Coverage for client.ts's per-process pool singleton: the pool-max/timeout defaults and their
 * env overrides passed to `pg.Pool`, the "second createDb() call with a different connection
 * string throws" guard (replacing the old silent `pool ??= ...` behavior), the idle-client error
 * handler that keeps a network blip from crashing the whole process, and pingDb/closeDb's
 * "throws/no-ops before createDb()" contracts. Mocks `pg` and `drizzle-orm/node-postgres` so no
 * real Postgres connection is attempted — the advisory-lock/migration-serialization behavior that
 * genuinely needs a real Postgres is already covered by
 * packages/db/test/run-migrations.integration.test.ts.
 */
import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { PoolMock, drizzleMock } = vi.hoisted(() => {
  class PoolMock {
    static instances: PoolMock[] = [];
    options: Record<string, unknown>;
    ended = false;
    listeners: Record<string, ((...args: unknown[]) => void)[]> = {};
    queries: unknown[][] = [];

    constructor(options: Record<string, unknown>) {
      this.options = options;
      PoolMock.instances.push(this);
    }

    on(event: string, listener: (...args: unknown[]) => void) {
      if (!this.listeners[event]) this.listeners[event] = [];
      this.listeners[event].push(listener);
      return this;
    }

    emit(event: string, ...args: unknown[]) {
      for (const listener of this.listeners[event] ?? []) listener(...args);
    }

    query(...args: unknown[]) {
      this.queries.push(args);
      return Promise.resolve({ rows: [] });
    }

    end() {
      this.ended = true;
      return Promise.resolve();
    }
  }
  return { PoolMock, drizzleMock: vi.fn((pool: unknown) => ({ $client: pool })) };
});

vi.mock('pg', () => ({ Pool: PoolMock }));
vi.mock('drizzle-orm/node-postgres', () => ({ drizzle: drizzleMock }));
vi.mock('@streamtool/shared', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@streamtool/shared')>();
  return { ...actual, createLogger: () => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn() }) };
});

const ENV_KEYS = [
  'DB_POOL_MAX',
  'DB_STATEMENT_TIMEOUT_MS',
  'DB_IDLE_IN_TRANSACTION_SESSION_TIMEOUT_MS',
];

beforeEach(() => {
  vi.resetModules();
  PoolMock.instances = [];
  for (const key of ENV_KEYS) delete process.env[key];
});

afterEach(() => {
  for (const key of ENV_KEYS) delete process.env[key];
});

describe('createDb', () => {
  it('throws when no connection string is provided and DATABASE_URL is unset', async () => {
    delete process.env.DATABASE_URL;
    const { createDb } = await import('./client.js');
    expect(() => createDb(undefined)).toThrow('DATABASE_URL is not set.');
  });

  it('creates a pool with the documented defaults (max 5, 30s statement/idle-in-transaction timeouts)', async () => {
    const { createDb } = await import('./client.js');
    createDb('postgres://localhost/test');
    expect(PoolMock.instances).toHaveLength(1);
    expect(PoolMock.instances[0].options).toMatchObject({
      connectionString: 'postgres://localhost/test',
      max: 5,
      connectionTimeoutMillis: 10_000,
      statement_timeout: 30_000,
      query_timeout: 35_000, // the server ends a slow query first
      idle_in_transaction_session_timeout: 30_000,
    });
  });

  it('honors DB_POOL_MAX / DB_STATEMENT_TIMEOUT_MS / DB_IDLE_IN_TRANSACTION_SESSION_TIMEOUT_MS env overrides', async () => {
    process.env.DB_POOL_MAX = '20';
    process.env.DB_STATEMENT_TIMEOUT_MS = '5000';
    process.env.DB_IDLE_IN_TRANSACTION_SESSION_TIMEOUT_MS = '9000';
    const { createDb } = await import('./client.js');
    createDb('postgres://localhost/test');
    expect(PoolMock.instances[0].options).toMatchObject({
      max: 20,
      statement_timeout: 5000,
      idle_in_transaction_session_timeout: 9000,
    });
  });

  it('reuses the same pool (singleton) on repeated calls with the same connection string', async () => {
    const { createDb } = await import('./client.js');
    createDb('postgres://localhost/test');
    createDb('postgres://localhost/test');
    createDb('postgres://localhost/test');
    expect(PoolMock.instances).toHaveLength(1);
  });

  it('throws when called a second time with a different connection string in the same process', async () => {
    const { createDb } = await import('./client.js');
    createDb('postgres://localhost/test-a');
    expect(() => createDb('postgres://localhost/test-b')).toThrow(
      'createDb() was already called with a different DATABASE_URL in this process',
    );
    // The bad second call must not have replaced or added to the pool.
    expect(PoolMock.instances).toHaveLength(1);
  });

  it("logs (but doesn't throw/crash) when the underlying pool emits an idle-client 'error' event", async () => {
    const { createDb } = await import('./client.js');
    createDb('postgres://localhost/test');
    const pool = PoolMock.instances[0];
    expect(() =>
      pool.emit('error', new Error('terminating connection due to administrator command')),
    ).not.toThrow();
  });
});

it('listens for errors on every client, so one lost inside a transaction does not end the process', async () => {
  const { createDb } = await import('./client.js');
  createDb('postgres://localhost/a');
  const client = new EventEmitter();
  PoolMock.instances[0].emit('connect', client);
  expect(() => client.emit('error', new Error('Connection terminated'))).not.toThrow();
});

describe('pingDb', () => {
  it('throws when called before createDb() in this process', async () => {
    const { pingDb } = await import('./client.js');
    await expect(pingDb()).rejects.toThrow('pingDb() called before createDb() — no pool to ping.');
  });

  it('issues a SELECT 1 against the pool once createDb() has run', async () => {
    const { createDb, pingDb } = await import('./client.js');
    createDb('postgres://localhost/test');
    await pingDb();
    expect(PoolMock.instances[0].queries).toEqual([['SELECT 1']]);
  });
});

describe('closeDb', () => {
  it('is a no-op when createDb() was never called', async () => {
    const { closeDb } = await import('./client.js');
    await expect(closeDb()).resolves.toBeUndefined();
  });

  it('ends the pool and clears the singleton so a subsequent createDb() can use a different connection string', async () => {
    const { createDb, closeDb } = await import('./client.js');
    createDb('postgres://localhost/test-a');
    await closeDb();
    expect(PoolMock.instances[0].ended).toBe(true);

    // After closeDb(), a fresh createDb() with a DIFFERENT connection string must succeed (no
    // longer guarded by the "already called with a different DATABASE_URL" check).
    expect(() => createDb('postgres://localhost/test-b')).not.toThrow();
    expect(PoolMock.instances).toHaveLength(2);
  });
});
