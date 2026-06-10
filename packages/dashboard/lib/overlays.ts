const OVERLAYS_URL = process.env.OVERLAYS_URL ?? 'http://overlays:4007';
const OVERLAYS_TOKEN = process.env.OVERLAYS_TOKEN;

// overlays is reachable over the cluster network, not the public internet — see core.ts's
// REQUEST_TIMEOUT_MS comment for why this is tighter than the 10s convention used for outbound
// calls to third-party APIs elsewhere in this repo. Without this, a slow/hung overlays service
// would hang every server action and page render that touches it, indefinitely.
const REQUEST_TIMEOUT_MS = 8_000;

export class OverlaysApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

async function requestOnce<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${OVERLAYS_URL}${path}`, {
    ...init,
    headers: {
      'content-type': 'application/json',
      ...(OVERLAYS_TOKEN ? { authorization: `Bearer ${OVERLAYS_TOKEN}` } : {}),
      ...init?.headers,
    },
    cache: 'no-store',
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!res.ok) throw new OverlaysApiError(res.status, await res.text().catch(() => res.statusText));
  if (res.status === 204) return undefined as T;
  return res.json() as Promise<T>;
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const method = (init?.method ?? 'GET').toUpperCase();
  try {
    return await requestOnce<T>(path, init);
  } catch (err) {
    // A single retry is only safe for reads: overlays answered (even with an error status) so
    // it's an OverlaysApiError, not a network/timeout failure, or this wasn't a GET — retrying a
    // mutation that already applied server-side but timed out on the response back could
    // double-apply it (double-fire an overlay test event, double-reset the tip cup). See O1 in
    // the review, and core.ts's identical retry rationale.
    if (method !== 'GET' || err instanceof OverlaysApiError) throw err;
    return await requestOnce<T>(path, init);
  }
}

export const overlaysApi = {
  get: <T>(path: string) => request<T>(path),
  post: <T>(path: string, body?: unknown) =>
    request<T>(path, { method: 'POST', body: body ? JSON.stringify(body) : undefined }),
};

export function overlayPublicUrl(path: string) {
  return `${process.env.OVERLAYS_PUBLIC_URL ?? OVERLAYS_URL}${path}`;
}
