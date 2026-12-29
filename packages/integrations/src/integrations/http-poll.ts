/**
 * Generic HTTP Poll integration. Same "multiple named instances, no code
 * required" idea as the generic WebSocket Client, for services that only
 * offer a REST endpoint (a leaderboard API, a weather API, anything without
 * a webhook or WS option). Each instance polls on its own interval, extracts
 * one value via JSONPath, and emits http.poll.change when that value
 * changes per the configured diff strategy. lastValue is persisted so a
 * restart doesn't cause a spurious "changed" event with no prior baseline.
 */
import { schema } from '@streamtool/db';
import {
  assertPublicUrl,
  asyncHandler,
  createLogger,
  guardedFetch,
  WS_PROTOCOLS,
} from '@streamtool/shared';
import { eq } from 'drizzle-orm';
import type { Router } from 'express';
import { extractJsonPath } from '../jsonpath.js';
import type { IntegrationDeps, IntegrationModule, RunningIntegration } from '../types.js';

const log = createLogger('integrations');

type DiffStrategy = 'any-change' | 'numeric-increase' | 'new-array-item';

interface InstanceRow {
  id: number;
  name: string;
  url: string;
  method: string;
  headers: Record<string, string>;
  pollIntervalMs: number;
  jsonPath: string;
  diffStrategy: DiffStrategy;
  lastValue: unknown;
}

const MIN_POLL_MS = 5_000;
const FETCH_TIMEOUT_MS = 10_000;
const MAX_BODY_BYTES = 1_000_000;

function hasChanged(strategy: DiffStrategy, previous: unknown, next: unknown): boolean {
  switch (strategy) {
    case 'numeric-increase':
      return typeof next === 'number' && (typeof previous !== 'number' || next > previous);
    case 'new-array-item':
      return Array.isArray(next) && (!Array.isArray(previous) || next.length > previous.length);
    default:
      return JSON.stringify(previous) !== JSON.stringify(next);
  }
}

async function readJsonCapped(response: Response): Promise<unknown> {
  const contentLength = response.headers.get('content-length');
  if (contentLength && Number(contentLength) > MAX_BODY_BYTES) {
    throw new Error(`response body too large (${contentLength} bytes)`);
  }
  if (!response.body) return response.json();
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_BODY_BYTES) {
      await reader.cancel();
      throw new Error(`response body exceeded ${MAX_BODY_BYTES} bytes`);
    }
    chunks.push(value);
  }
  const text = Buffer.concat(chunks.map((c) => Buffer.from(c))).toString('utf8');
  return JSON.parse(text);
}

const settingsOf = (row: InstanceRow) =>
  JSON.stringify([
    row.id,
    row.url,
    row.method,
    row.headers,
    row.pollIntervalMs,
    row.jsonPath,
    row.diffStrategy,
  ]);

function create(deps: IntegrationDeps): RunningIntegration {
  const timers = new Map<string, NodeJS.Timeout>();
  /** The settings each timer was started with, to leave it alone while they stay the same. */
  const started = new Map<string, string>();
  const inFlight = new Set<string>();
  let running = false;

  async function loadRows(): Promise<InstanceRow[]> {
    const rows = await deps.db
      .select()
      .from(schema.httpPollInstances)
      .where(eq(schema.httpPollInstances.enabled, true));
    return rows as InstanceRow[];
  }

  async function poll(row: InstanceRow) {
    if (inFlight.has(row.name)) return; // previous poll of this instance hasn't finished — don't stack requests on a hung endpoint
    inFlight.add(row.name);
    try {
      // re-checked every poll, not just at create time — DNS can rebind between the two; the
      // guardedFetch itself pins every real connection's resolution to the same validated
      // check (see net-guard.ts's own doc comment for the TOCTOU this closes — C4).
      const response = await guardedFetch(
        row.url,
        {
          method: row.method,
          headers: row.headers,
          signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        },
        WS_PROTOCOLS,
      );
      const json = await readJsonCapped(response);
      const value = extractJsonPath(json, row.jsonPath);
      if (hasChanged(row.diffStrategy, row.lastValue, value)) {
        await deps.publish({
          platform: 'http-poll',
          type: 'http.poll.change',
          source: { userId: row.name, username: row.name, displayName: row.name },
          data: {
            instanceName: row.name,
            value,
            previousValue: row.lastValue,
            strategy: row.diffStrategy,
          },
        });
        row.lastValue = value;
        await deps.db
          .update(schema.httpPollInstances)
          .set({ lastValue: value, updatedAt: new Date() })
          .where(eq(schema.httpPollInstances.id, row.id));
      }
    } catch (err) {
      log.error(`http-poll "${row.name}" failed`, {
        instanceName: row.name,
        error: (err as Error).message,
      });
    } finally {
      inFlight.delete(row.name);
    }
  }

  function startInstance(row: InstanceRow) {
    stopInstance(row.name);
    const intervalMs = Math.max(MIN_POLL_MS, row.pollIntervalMs);
    const timer = setInterval(() => void poll(row), intervalMs);
    timers.set(row.name, timer);
    started.set(row.name, settingsOf(row));
  }

  function stopInstance(name: string) {
    const timer = timers.get(name);
    if (timer) clearInterval(timer);
    timers.delete(name);
    started.delete(name);
  }

  async function reconcile() {
    const rows = await loadRows();
    const wanted = new Set(rows.map((r) => r.name));
    for (const name of [...timers.keys()]) {
      if (!wanted.has(name)) stopInstance(name);
    }
    for (const row of rows) {
      if (started.get(row.name) !== settingsOf(row)) startInstance(row);
    }
  }

  return {
    name: 'http-poll',
    async enable() {
      running = true;
      await reconcile();
    },
    async disable() {
      running = false;
      for (const name of [...timers.keys()]) stopInstance(name);
    },
    refresh: reconcile,
    isConnected() {
      return running && timers.size > 0;
    },
    registerRoutes(router: Router) {
      router.get(
        '/instances',
        asyncHandler(async (_req, res) => {
          const rows = await deps.db.select().from(schema.httpPollInstances);
          res.json(rows);
        }),
      );
      router.post(
        '/instances',
        asyncHandler(async (req, res) => {
          const body = req.body as Partial<InstanceRow> & { enabled?: boolean };
          if (!body.name || !body.url || !body.jsonPath) {
            res.status(400).json({ error: 'name, url, and jsonPath are required' });
            return;
          }
          try {
            await assertPublicUrl(body.url, WS_PROTOCOLS);
          } catch (err) {
            res.status(400).json({ error: (err as Error).message });
            return;
          }
          await deps.db.insert(schema.httpPollInstances).values({
            name: body.name,
            url: body.url,
            method: body.method ?? 'GET',
            headers: body.headers ?? {},
            pollIntervalMs: Math.max(MIN_POLL_MS, body.pollIntervalMs ?? 30000),
            jsonPath: body.jsonPath,
            diffStrategy: body.diffStrategy ?? 'any-change',
            enabled: body.enabled ?? true,
          });
          if (running) await reconcile();
          res.status(201).json({ ok: true });
        }),
      );
      router.delete(
        '/instances/:name',
        asyncHandler(async (req, res) => {
          await deps.db
            .delete(schema.httpPollInstances)
            .where(eq(schema.httpPollInstances.name, req.params.name));
          stopInstance(req.params.name);
          res.json({ ok: true });
        }),
      );
    },
  };
}

export const httpPollModule: IntegrationModule = {
  name: 'http-poll',
  instances: true,
  create,
};
