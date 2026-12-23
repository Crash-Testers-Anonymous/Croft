// Feature flags from Flipt (registry.example.com), the estate standard (wiki: "Feature flags: how apps read
// Flipt"). Flags are evaluated in-process by Flipt's client SDK from a snapshot it refreshes in the
// background, so a flag switched in Flipt takes effect within FLIPT_UPDATE_INTERVAL seconds, without a
// redeploy. Flipt is never needed to start or serve: every read names the value to use when the flag
// cannot be evaluated (no snapshot yet, no such flag), and that value is always the behaviour without the
// feature. Once a snapshot is loaded, a Flipt outage keeps the last known state.
import { ErrorStrategy, FliptClient } from '@flipt-io/flipt-client-js';

export interface Flags {
  /** The flag's value, or `fallback` when Flipt has no answer (unreachable, not configured, no such flag). */
  bool(key: string, fallback: boolean): boolean;
  close(): void;
}

type Env = Record<string, string | undefined>;
type Log = (msg: string) => void;

/** Flags that always answer the fallback: local runs and tests, or Flipt not configured. */
export const staticFlags: Flags = { bool: (_key, fallback) => fallback, close: () => {} };

export async function createFlags(env: Env, log: Log): Promise<Flags> {
  const url = env.FLIPT_URL?.replace(/\/$/, '');
  if (!url) return staticFlags;
  const environment = env.FLIPT_ENVIRONMENT || 'production';
  const namespace = env.FLIPT_NAMESPACE || 'croft';
  const token = env.FLIPT_CLIENT_TOKEN;
  // The environment-scoped snapshot route. The SDK's default route
  // (/internal/v1/evaluation/snapshot) drops the environment before Flipt's
  // authorization check, so a per-environment token is refused there
  // (flipt-io/flipt#6763: fixed upstream, in no release as of v2.14.3; drop
  // this fetcher once the deployed Flipt has the fix).
  const snapshotUrl = `${url}/client/v2/environments/${encodeURIComponent(environment)}/namespaces/${encodeURIComponent(namespace)}/snapshot`;

  const interval = Number(env.FLIPT_UPDATE_INTERVAL) || 30;
  const options = {
    url,
    environment,
    namespace,
    updateInterval: interval,
    // Keep the last good state when a refresh fails.
    errorStrategy: ErrorStrategy.Fallback,
    fetcher: async (opts?: { etag?: string }) => {
      const headers: Record<string, string> = { Accept: 'application/json' };
      if (token) headers.Authorization = `Bearer ${token}`;
      if (opts?.etag) headers['If-None-Match'] = opts.etag;
      const resp = await fetch(snapshotUrl, { headers, signal: AbortSignal.timeout(5000) });
      if (!resp.ok && resp.status !== 304) throw new Error(`Flipt snapshot: HTTP ${resp.status}`);
      return resp;
    },
  };

  // FliptClient.init throws when the first fetch fails (Fallback only covers
  // later refreshes), so a Flipt that is down at startup is retried in the
  // background; until then every read answers its fallback.
  let client: FliptClient | undefined;
  let closed = false;
  let retry: NodeJS.Timeout | undefined;
  let lastError = '';
  const connect = async () => {
    try {
      const c = await FliptClient.init(options);
      if (closed) c.close();
      else client = c;
      if (lastError) log('feature flags: connected to Flipt');
    } catch (e) {
      const msg = (e as Error).message;
      if (msg !== lastError)
        log(`feature flags: no answer from Flipt, using fallbacks until it answers: ${msg}`);
      lastError = msg;
      if (!closed) retry = setTimeout(connect, interval * 1000).unref();
    }
  };
  await connect();

  const warned = new Set<string>();
  return {
    bool(key, fallback) {
      if (!client) return fallback;
      try {
        const { enabled } = client.evaluateBoolean({
          flagKey: key,
          entityId: 'croft',
          context: {},
        });
        warned.delete(key);
        return enabled;
      } catch (e) {
        if (!warned.has(key)) {
          warned.add(key);
          log(`flag ${key}: using fallback ${fallback}: ${(e as Error).message}`);
        }
        return fallback;
      }
    },
    close() {
      closed = true;
      clearTimeout(retry);
      client?.close();
    },
  };
}
