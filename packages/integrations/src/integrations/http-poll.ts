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
import { eq } from 'drizzle-orm';
import type { Router } from 'express';
import { extractJsonPath } from '../jsonpath.js';
import type { IntegrationDeps, IntegrationModule, RunningIntegration } from '../types.js';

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

function create(deps: IntegrationDeps): RunningIntegration {
  const timers = new Map<string, NodeJS.Timeout>();
  let running = false;

  async function loadRows(): Promise<InstanceRow[]> {
    const rows = await deps.db
      .select()
      .from(schema.httpPollInstances)
      .where(eq(schema.httpPollInstances.enabled, true));
    return rows as InstanceRow[];
  }

  async function poll(row: InstanceRow) {
    try {
      const response = await fetch(row.url, { method: row.method, headers: row.headers });
      const json = await response.json();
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
      console.error(`[integrations] http-poll "${row.name}" failed:`, (err as Error).message);
    }
  }

  function startInstance(row: InstanceRow) {
    stopInstance(row.name);
    const timer = setInterval(() => void poll(row), row.pollIntervalMs);
    timers.set(row.name, timer);
  }

  function stopInstance(name: string) {
    const timer = timers.get(name);
    if (timer) clearInterval(timer);
    timers.delete(name);
  }

  async function reconcile() {
    const rows = await loadRows();
    const wanted = new Set(rows.map((r) => r.name));
    for (const name of [...timers.keys()]) {
      if (!wanted.has(name)) stopInstance(name);
    }
    for (const row of rows) startInstance(row);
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
    isConnected() {
      return running && timers.size > 0;
    },
    registerRoutes(router: Router) {
      router.get('/instances', async (_req, res) => {
        const rows = await deps.db.select().from(schema.httpPollInstances);
        res.json(rows);
      });
      router.post('/instances', async (req, res) => {
        const body = req.body as Partial<InstanceRow> & { enabled?: boolean };
        if (!body.name || !body.url || !body.jsonPath) {
          res.status(400).json({ error: 'name, url, and jsonPath are required' });
          return;
        }
        await deps.db.insert(schema.httpPollInstances).values({
          name: body.name,
          url: body.url,
          method: body.method ?? 'GET',
          headers: body.headers ?? {},
          pollIntervalMs: body.pollIntervalMs ?? 30000,
          jsonPath: body.jsonPath,
          diffStrategy: body.diffStrategy ?? 'any-change',
          enabled: body.enabled ?? true,
        });
        if (running) await reconcile();
        res.status(201).json({ ok: true });
      });
      router.delete('/instances/:name', async (req, res) => {
        await deps.db
          .delete(schema.httpPollInstances)
          .where(eq(schema.httpPollInstances.name, req.params.name));
        stopInstance(req.params.name);
        res.json({ ok: true });
      });
    },
  };
}

export const httpPollModule: IntegrationModule = {
  name: 'http-poll',
  create,
};
