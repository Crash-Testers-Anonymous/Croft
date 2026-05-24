const OVERLAYS_URL = process.env.OVERLAYS_URL ?? 'http://overlays:4007';
const OVERLAYS_TOKEN = process.env.OVERLAYS_TOKEN;

export class OverlaysApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${OVERLAYS_URL}${path}`, {
    ...init,
    headers: {
      'content-type': 'application/json',
      ...(OVERLAYS_TOKEN ? { authorization: `Bearer ${OVERLAYS_TOKEN}` } : {}),
      ...init?.headers,
    },
    cache: 'no-store',
  });
  if (!res.ok) throw new OverlaysApiError(res.status, await res.text().catch(() => res.statusText));
  if (res.status === 204) return undefined as T;
  return res.json() as Promise<T>;
}

export const overlaysApi = {
  get: <T>(path: string) => request<T>(path),
  post: <T>(path: string, body?: unknown) =>
    request<T>(path, { method: 'POST', body: body ? JSON.stringify(body) : undefined }),
};

export function overlayPublicUrl(path: string) {
  return `${process.env.OVERLAYS_PUBLIC_URL ?? OVERLAYS_URL}${path}`;
}
