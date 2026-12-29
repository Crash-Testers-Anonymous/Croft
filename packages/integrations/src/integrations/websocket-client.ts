/**
 * Generic WebSocket Client integration. Unlike every other integration in
 * this service, it manages many named instances rather than one fixed
 * connection — each row in websocket_client_instances is an independent
 * outbound WS connection to some third-party service, configured entirely
 * by the streamer (URL, optional auth header, reconnect policy, and a
 * JSONPath mapping from inbound JSON to a StreamEvent). This is the escape
 * hatch for services that don't have (and may never get) a first-party
 * integration.
 */
import { schema } from '@streamtool/db';
import {
  assertPublicUrl,
  asyncHandler,
  createLogger,
  decryptSecret,
  encryptSecret,
  WS_PROTOCOLS,
} from '@streamtool/shared';
import { eq } from 'drizzle-orm';
import type { Router } from 'express';
import { WebSocket } from 'ws';
import { extractJsonPath } from '../jsonpath.js';
import type {
  ActionStepResult,
  IntegrationDeps,
  IntegrationModule,
  RunningIntegration,
} from '../types.js';

const log = createLogger('integrations');

interface MappingRule {
  /** Only apply this rule if the value at `when.path` equals `when.equals`. Omit for a catch-all rule. */
  when?: { path: string; equals: unknown };
  /** Logical event name surfaced as data.eventType — the fixed EventType is always 'websocket.client.message'. */
  eventType: string;
  sourceUserIdPath?: string;
  sourceUsernamePath?: string;
  /** JSONPath into the inbound message for the event's data payload; defaults to the whole message. */
  dataPath?: string;
}

interface InstanceRow {
  id: number;
  name: string;
  url: string;
  authHeaderName: string | null;
  authHeaderValue: string | null;
  reconnectPolicy: Record<string, unknown>;
  mapping: MappingRule[];
}

const DEFAULT_INITIAL_DELAY_MS = 1000;
const DEFAULT_MAX_DELAY_MS = 30000;
const MAX_PAYLOAD_BYTES = 5_000_000;
const HEARTBEAT_INTERVAL_MS = 30_000;

function applyMapping(instanceName: string, mapping: MappingRule[], message: unknown) {
  const rule =
    mapping.find((r) => r.when && extractJsonPath(message, r.when.path) === r.when.equals) ??
    mapping.find((r) => !r.when);
  // Without any rule, as one added on the dashboard: every message, as it is.
  if (!rule && mapping.length > 0) return null;
  if (!rule)
    return { eventType: 'message', userId: instanceName, username: instanceName, data: message };
  const data = rule.dataPath ? extractJsonPath(message, rule.dataPath) : message;
  const userId = rule.sourceUserIdPath
    ? extractJsonPath(message, rule.sourceUserIdPath)
    : undefined;
  const username = rule.sourceUsernamePath
    ? extractJsonPath(message, rule.sourceUsernamePath)
    : undefined;
  return {
    eventType: rule.eventType,
    userId: userId !== undefined ? String(userId) : instanceName,
    username: username !== undefined ? String(username) : instanceName,
    data,
  };
}

/** Cheap fingerprint of the fields that actually affect a live connection, so reconcile() can tell "instance edited" from "instance untouched". */
function connectionFingerprint(row: InstanceRow): string {
  return JSON.stringify({
    url: row.url,
    authHeaderName: row.authHeaderName,
    authHeaderValue: row.authHeaderValue,
    mapping: row.mapping,
  });
}

interface ConnectionEntry {
  socket: WebSocket | null;
  row: InstanceRow;
  fingerprint: string;
  timer: NodeJS.Timeout | null;
  heartbeat: NodeJS.Timeout | null;
  attempt: number;
  awaitingPong: boolean;
}

function create(deps: IntegrationDeps): RunningIntegration {
  const connections = new Map<string, ConnectionEntry>();
  let running = false;

  async function loadRows(): Promise<InstanceRow[]> {
    const rows = await deps.db
      .select()
      .from(schema.websocketClientInstances)
      .where(eq(schema.websocketClientInstances.enabled, true));
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      url: r.url,
      authHeaderName: r.authHeaderName,
      authHeaderValue: r.authHeaderValue ? decryptSecret(r.authHeaderValue) : null,
      reconnectPolicy: r.reconnectPolicy,
      mapping: r.mapping as unknown as MappingRule[],
    }));
  }

  function stopHeartbeat(entry: ConnectionEntry) {
    if (entry.heartbeat) clearInterval(entry.heartbeat);
    entry.heartbeat = null;
  }

  function startHeartbeat(entry: ConnectionEntry) {
    stopHeartbeat(entry);
    entry.heartbeat = setInterval(() => {
      if (!entry.socket || entry.socket.readyState !== WebSocket.OPEN) return;
      if (entry.awaitingPong) {
        // Half-open TCP never fires 'close' on its own — this is the only
        // signal that the connection is actually dead and needs a reconnect.
        entry.socket.terminate();
        return;
      }
      entry.awaitingPong = true;
      entry.socket.ping();
    }, HEARTBEAT_INTERVAL_MS);
  }

  async function connectInstance(row: InstanceRow) {
    // guarded.lookup is passed straight into `ws`'s own `lookup` option below (which forwards it
    // into http(s).request -> net/tls.connect) so every real connection re-validates, not just
    // this upfront check — see net-guard.ts's own doc comment for the TOCTOU this closes (C4).
    let guarded: Awaited<ReturnType<typeof assertPublicUrl>>;
    try {
      guarded = await assertPublicUrl(row.url, WS_PROTOCOLS);
    } catch (err) {
      log.error(`websocket-client "${row.name}" refused`, {
        instanceName: row.name,
        error: (err as Error).message,
      });
      return;
    }
    const headers: Record<string, string> = {};
    if (row.authHeaderName && row.authHeaderValue)
      headers[row.authHeaderName] = row.authHeaderValue;
    const socket = new WebSocket(row.url, {
      headers,
      maxPayload: MAX_PAYLOAD_BYTES,
      lookup: guarded.lookup,
    });
    const entry: ConnectionEntry = connections.get(row.name) ?? {
      socket: null,
      row,
      fingerprint: connectionFingerprint(row),
      timer: null,
      heartbeat: null,
      attempt: 0,
      awaitingPong: false,
    };
    entry.socket = socket;
    entry.row = row;
    entry.fingerprint = connectionFingerprint(row);
    connections.set(row.name, entry);

    socket.on('open', () => {
      entry.attempt = 0;
      startHeartbeat(entry);
    });
    socket.on('pong', () => {
      entry.awaitingPong = false;
    });
    socket.on('message', (raw: Buffer) => {
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw.toString());
      } catch {
        return;
      }
      const mapped = applyMapping(row.name, row.mapping, parsed);
      if (!mapped) return;
      const data =
        mapped.data && typeof mapped.data === 'object' && !Array.isArray(mapped.data)
          ? (mapped.data as object)
          : { value: mapped.data };
      deps
        .publish({
          platform: 'websocket-client',
          type: 'websocket.client.message',
          source: {
            userId: mapped.userId,
            username: mapped.username,
            displayName: mapped.username,
          },
          data: { instanceName: row.name, eventType: mapped.eventType, ...data },
          raw: parsed,
        })
        .catch((err) =>
          log.error('failed to publish websocket.client.message event', { error: err }),
        );
    });
    socket.on('close', () => {
      entry.socket = null;
      stopHeartbeat(entry);
      if (!running) return;
      const initialDelay = Number(row.reconnectPolicy.initialDelayMs ?? DEFAULT_INITIAL_DELAY_MS);
      const maxDelay = Number(row.reconnectPolicy.maxDelayMs ?? DEFAULT_MAX_DELAY_MS);
      const delay = Math.min(initialDelay * 2 ** entry.attempt, maxDelay);
      entry.attempt += 1;
      entry.timer = setTimeout(() => void connectInstance(row), delay);
    });
    socket.on('error', (err: Error) => {
      log.error(`websocket-client "${row.name}" error`, {
        instanceName: row.name,
        error: err.message,
      });
    });
  }

  function disconnectInstance(name: string) {
    const entry = connections.get(name);
    if (!entry) return;
    if (entry.timer) clearTimeout(entry.timer);
    stopHeartbeat(entry);
    entry.socket?.close();
    connections.delete(name);
  }

  async function reconcile() {
    const rows = await loadRows();
    const wanted = new Map(rows.map((r) => [r.name, r]));
    for (const name of [...connections.keys()]) {
      if (!wanted.has(name)) disconnectInstance(name);
    }
    for (const row of rows) {
      const existing = connections.get(row.name);
      if (!existing) {
        void connectInstance(row);
        continue;
      }
      if (existing.fingerprint !== connectionFingerprint(row)) {
        disconnectInstance(row.name);
        void connectInstance(row);
      }
    }
  }

  return {
    name: 'websocket-client',
    async enable() {
      running = true;
      await reconcile();
    },
    async disable() {
      running = false;
      for (const name of [...connections.keys()]) disconnectInstance(name);
    },
    refresh: reconcile,
    isConnected() {
      return [...connections.values()].some((c) => c.socket?.readyState === WebSocket.OPEN);
    },
    async handleCommand(_type, payload): Promise<ActionStepResult> {
      const instanceName = String(payload.instance ?? '');
      const entry = connections.get(instanceName);
      if (!entry?.socket || entry.socket.readyState !== WebSocket.OPEN) {
        return { ok: false, error: `websocket-client instance "${instanceName}" is not connected` };
      }
      entry.socket.send(JSON.stringify(payload.payload ?? {}));
      return { ok: true };
    },
    registerRoutes(router: Router) {
      router.get(
        '/instances',
        asyncHandler(async (_req, res) => {
          const rows = await deps.db.select().from(schema.websocketClientInstances);
          res.json(
            rows.map((r) => ({ ...r, authHeaderValue: r.authHeaderValue ? '••••••' : null })),
          );
        }),
      );
      router.post(
        '/instances',
        asyncHandler(async (req, res) => {
          const body = req.body as Partial<InstanceRow> & { enabled?: boolean };
          if (!body.name || !body.url) {
            res.status(400).json({ error: 'name and url are required' });
            return;
          }
          try {
            await assertPublicUrl(body.url, WS_PROTOCOLS);
          } catch (err) {
            res.status(400).json({ error: (err as Error).message });
            return;
          }
          await deps.db.insert(schema.websocketClientInstances).values({
            name: body.name,
            url: body.url,
            enabled: body.enabled ?? true,
            authHeaderName: body.authHeaderName ?? null,
            authHeaderValue: body.authHeaderValue ? encryptSecret(body.authHeaderValue) : null,
            reconnectPolicy: body.reconnectPolicy ?? {},
            mapping: (body.mapping as unknown as Record<string, unknown>[]) ?? [],
          });
          if (running) await reconcile();
          res.status(201).json({ ok: true });
        }),
      );
      router.delete(
        '/instances/:name',
        asyncHandler(async (req, res) => {
          await deps.db
            .delete(schema.websocketClientInstances)
            .where(eq(schema.websocketClientInstances.name, req.params.name));
          disconnectInstance(req.params.name);
          res.json({ ok: true });
        }),
      );
    },
  };
}

export const websocketClientModule: IntegrationModule = {
  name: 'websocket-client',
  commandTypes: ['websocket.client.send'],
  instances: true,
  create,
};
