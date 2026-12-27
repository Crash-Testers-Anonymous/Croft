const CORE_URL = process.env.CORE_URL ?? 'http://core:4000';
const SERVICE_TOKEN = process.env.SERVICE_TOKEN;

// core is reachable over the cluster network, not the public internet — tighter than the 10s
// convention used elsewhere in this repo for outbound calls to third-party APIs (see
// packages/core/src/plugins/builtin.ts's HTTP_REQUEST_TIMEOUT_MS, packages/integrations's
// FETCH_TIMEOUT_MS). Without this, a slow/hung core would hang every server action and page
// render that touches it, indefinitely — the operator's whole dashboard, not just one request.
const REQUEST_TIMEOUT_MS = 8_000;

export class CoreApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

async function requestOnce<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${CORE_URL}${path}`, {
    ...init,
    headers: {
      'content-type': 'application/json',
      ...(SERVICE_TOKEN ? { authorization: `Bearer ${SERVICE_TOKEN}` } : {}),
      ...init?.headers,
    },
    cache: 'no-store',
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new CoreApiError(res.status, body || res.statusText);
  }
  if (res.status === 204) return undefined as T;
  return res.json() as Promise<T>;
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const method = (init?.method ?? 'GET').toUpperCase();
  try {
    return await requestOnce<T>(path, init);
  } catch (err) {
    // A single retry is only safe for reads: core answered (even with an error status) so it's a
    // CoreApiError, not a network/timeout failure, or this wasn't a GET — retrying a mutation
    // that already applied server-side but timed out on the response back could double-apply it
    // (double-fire an action, double-redeem a store item). See O1 in the review.
    if (method !== 'GET' || err instanceof CoreApiError) throw err;
    return await requestOnce<T>(path, init);
  }
}

export const core = {
  get: <T>(path: string) => request<T>(path),
  post: <T>(path: string, body?: unknown) =>
    request<T>(path, { method: 'POST', body: body ? JSON.stringify(body) : undefined }),
  put: <T>(path: string, body?: unknown) =>
    request<T>(path, { method: 'PUT', body: body ? JSON.stringify(body) : undefined }),
  del: <T>(path: string, body?: unknown) =>
    request<T>(path, { method: 'DELETE', body: body ? JSON.stringify(body) : undefined }),
};

export function coreUrl(path: string) {
  return `${CORE_URL}${path}`;
}
