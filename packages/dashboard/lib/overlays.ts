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

// File uploads (the overlay-upload route below) legitimately take longer than a plain JSON
// mutation — long enough over a slow connection that the shared 8s REQUEST_TIMEOUT_MS would
// abort a perfectly good upload mid-transfer. No retry wrapper here either: unlike a GET, retrying
// a partially-transferred multipart upload isn't safe.
const UPLOAD_TIMEOUT_MS = 30_000;

export const overlaysApi = {
  get: <T>(path: string) => request<T>(path),
  post: <T>(path: string, body?: unknown) =>
    request<T>(path, { method: 'POST', body: body ? JSON.stringify(body) : undefined }),
  put: <T>(path: string, body?: unknown) =>
    request<T>(path, { method: 'PUT', body: body ? JSON.stringify(body) : undefined }),
  del: <T>(path: string) => request<T>(path, { method: 'DELETE' }),
  postForm: async <T>(path: string, form: FormData): Promise<T> => {
    const res = await fetch(`${OVERLAYS_URL}${path}`, {
      method: 'POST',
      body: form,
      headers: OVERLAYS_TOKEN ? { authorization: `Bearer ${OVERLAYS_TOKEN}` } : undefined,
      cache: 'no-store',
      signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS),
    });
    if (!res.ok) {
      throw new OverlaysApiError(res.status, await res.text().catch(() => res.statusText));
    }
    if (res.status === 204) return undefined as T;
    return res.json() as Promise<T>;
  },
};

/**
 * The browser-facing address of an overlay, for OBS and "Preview": the dashboard's own, which passes
 * it on (pass-on.ts). OVERLAYS_PUBLIC_URL names another one, for overlays on a host of their own.
 * Both may be set to an empty string by Compose, which counts as not set.
 */
// Every browser-source URL shown to the streamer must carry OVERLAYS_TOKEN as a query param —
// ws-server.ts's WS upgrade handler destroys the socket on a token mismatch (and http.ts refuses
// to boot in production without OVERLAYS_TOKEN set at all), so a URL missing it connects and gets
// dropped instantly. Centralized here so every call site gets it automatically instead of each
// one having to remember to append it.
export function overlayPublicUrl(path: string, extraParams?: Record<string, string>) {
  const host =
    process.env.OVERLAYS_PUBLIC_URL?.trim() ||
    process.env.DASHBOARD_PUBLIC_URL?.trim() ||
    `http://localhost:${process.env.PORT || 3000}`;
  const base = host.replace(/\/+$/, '') + path;

  const params = new URLSearchParams(extraParams);
  if (OVERLAYS_TOKEN) params.set('token', OVERLAYS_TOKEN);
  const query = params.toString();
  return query ? `${base}?${query}` : base;
}
