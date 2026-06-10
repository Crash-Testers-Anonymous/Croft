const TTS_URL = process.env.TTS_URL ?? 'http://tts:4005';
const SERVICE_TOKEN = process.env.SERVICE_TOKEN;

// tts is reachable over the cluster network, not the public internet — see core.ts's
// REQUEST_TIMEOUT_MS comment for why this is tighter than the 10s convention used for outbound
// calls to third-party APIs elsewhere in this repo. Without this, a slow/hung tts service would
// hang every server action and page render that touches it, indefinitely.
const REQUEST_TIMEOUT_MS = 8_000;

export class TtsApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

async function requestOnce<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${TTS_URL}${path}`, {
    ...init,
    headers: {
      ...(init?.body instanceof FormData ? {} : { 'content-type': 'application/json' }),
      ...(SERVICE_TOKEN ? { authorization: `Bearer ${SERVICE_TOKEN}` } : {}),
      ...init?.headers,
    },
    cache: 'no-store',
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!res.ok) throw new TtsApiError(res.status, await res.text().catch(() => res.statusText));
  if (res.status === 204) return undefined as T;
  return res.json() as Promise<T>;
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const method = (init?.method ?? 'GET').toUpperCase();
  try {
    return await requestOnce<T>(path, init);
  } catch (err) {
    // A single retry is only safe for reads: tts answered (even with an error status) so it's a
    // TtsApiError, not a network/timeout failure, or this wasn't a GET — retrying a mutation
    // that already applied server-side but timed out on the response back could double-apply it
    // (double-skip the queue, double-upload an SFX). See O1 in the review, and core.ts's
    // identical retry rationale.
    if (method !== 'GET' || err instanceof TtsApiError) throw err;
    return await requestOnce<T>(path, init);
  }
}

export const ttsApi = {
  get: <T>(path: string) => request<T>(path),
  post: <T>(path: string, body?: unknown) =>
    request<T>(path, {
      method: 'POST',
      body: body instanceof FormData ? body : body ? JSON.stringify(body) : undefined,
    }),
  del: <T>(path: string) => request<T>(path, { method: 'DELETE' }),
};
