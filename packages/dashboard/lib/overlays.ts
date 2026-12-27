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
 * The browser-facing base URL for an overlay's OBS Browser Source link / "Preview" click — must
 * be something the operator's own browser can actually reach, unlike OVERLAYS_URL above (which
 * is correct for requestOnce()'s server-to-server fetches, but is the *internal* Docker/k8s
 * service hostname — e.g. `http://overlays:4007` — that only resolves inside the cluster
 * network, never from a browser).
 *
 * Two things had to be right here, and the previous version got both wrong:
 *  - `process.env.OVERLAYS_PUBLIC_URL ?? OVERLAYS_URL` used `??`, which only falls through on
 *    null/undefined — but docker-compose's `${OVERLAYS_PUBLIC_URL:-}` interpolation sets the
 *    container's env var to a defined EMPTY STRING when the operator's .env leaves it blank
 *    (the documented, common, "leave blank for local dev" case), not to nothing at all. So this
 *    silently always evaluated to `''`, producing a bare relative path like `/overlays/chat-box`
 *    — which a browser resolves against whatever origin it's currently on (the dashboard,
 *    localhost:3000), landing on a real 404 rather than the overlays service, localhost:4007.
 *  - Even with that fixed, falling back to OVERLAYS_URL itself is still wrong for the common
 *    local Docker Compose case for the same "internal hostname" reason above. The overlays port
 *    IS published to the host (`127.0.0.1:${OVERLAYS_PORT}:${OVERLAYS_PORT}` in
 *    docker-compose.yml), so swapping OVERLAYS_URL's *hostname* for `localhost` while keeping
 *    its port/protocol produces a link the browser can actually load without requiring the
 *    operator to set OVERLAYS_PUBLIC_URL just to get local testing working. A real
 *    non-localhost/Helm deployment should still set OVERLAYS_PUBLIC_URL explicitly — this
 *    fallback only carries the common local-dev path.
 */
// Every browser-source URL shown to the streamer must carry OVERLAYS_TOKEN as a query param —
// ws-server.ts's WS upgrade handler destroys the socket on a token mismatch (and http.ts refuses
// to boot in production without OVERLAYS_TOKEN set at all), so a URL missing it connects and gets
// dropped instantly. Centralized here so every call site gets it automatically instead of each
// one having to remember to append it.
export function overlayPublicUrl(path: string, extraParams?: Record<string, string>) {
  const configured = process.env.OVERLAYS_PUBLIC_URL?.trim();
  const base = (() => {
    if (configured) return `${configured}${path}`;
    try {
      const local = new URL(OVERLAYS_URL);
      local.hostname = 'localhost';
      return `${local.origin}${path}`;
    } catch {
      return `${OVERLAYS_URL}${path}`;
    }
  })();

  const params = new URLSearchParams(extraParams);
  if (OVERLAYS_TOKEN) params.set('token', OVERLAYS_TOKEN);
  const query = params.toString();
  return query ? `${base}?${query}` : base;
}
