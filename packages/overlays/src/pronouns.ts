/**
 * Pronouns a viewer chose on a public service (pr.alejo.io). Only this server asks it, with
 * caching, so the OBS browser source never talks to it and one viewer is one request per few
 * hours. Only Twitch logins exist there.
 */
const HOUR = 60 * 60_000;
const FOUND_MS = 6 * HOUR;
const NONE_MS = HOUR;
const ERROR_MS = 5 * 60_000;
const LIST_MS = 24 * HOUR;
const TIMEOUT_MS = 4000;
// A raid brings hundreds of new names at once: the service is asked a few at a time.
const AT_ONCE = 3;
const LINE_MAX = 500;
const LOGIN_RE = /^[a-z0-9_]{1,25}$/;

export interface PronounOptions {
  baseUrl: string;
  fetch?: (url: string, init?: RequestInit) => Promise<Response>;
  now?: () => number;
  maxEntries?: number;
}

export function createPronounLookup(options: PronounOptions) {
  const { baseUrl, now = Date.now, maxEntries = 2000 } = options;
  const doFetch = options.fetch ?? fetch;
  const cache = new Map<string, { value: string | null; expires: number }>();
  const inflight = new Map<string, Promise<string | null>>();
  let list: { names: Map<string, string>; expires: number } | null = null;
  let listPending: Promise<Map<string, string>> | null = null;
  const line: (() => void)[] = [];
  let asking = 0;

  async function getJson(path: string): Promise<unknown> {
    const res = await doFetch(`${baseUrl}${path}`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!res.ok) throw new Error(`pronoun service answered ${res.status}`);
    return res.json();
  }

  async function loadList(): Promise<Map<string, string>> {
    const entries = (await getJson('/pronouns')) as { name?: string; display?: string }[];
    const names = new Map(entries.map((e) => [String(e.name), String(e.display).slice(0, 20)]));
    list = { names, expires: now() + LIST_MS };
    return names;
  }

  async function displayName(id: string): Promise<string | null> {
    if (list && list.expires > now()) return list.names.get(id) ?? null;
    listPending ??= loadList().finally(() => {
      listPending = null;
    });
    return (await listPending).get(id) ?? null;
  }

  /** Waits for one of the few places, then does the work and passes the place on. */
  async function inTurn<T>(work: () => Promise<T>): Promise<T> {
    if (asking < AT_ONCE) asking++;
    else await new Promise<void>((resolve) => line.push(resolve));
    try {
      return await work();
    } finally {
      const next = line.shift();
      if (next) next();
      else asking--;
    }
  }

  async function ask(login: string): Promise<string | null> {
    let value: string | null = null;
    let ttl = NONE_MS;
    try {
      const rows = (await getJson(`/users/${login}`)) as { pronoun_id?: unknown }[];
      const id = rows[0]?.pronoun_id;
      if (typeof id === 'string') {
        value = await displayName(id);
        ttl = FOUND_MS;
      }
    } catch {
      ttl = ERROR_MS;
    }
    cache.delete(login);
    cache.set(login, { value, expires: now() + ttl });
    // A Map keeps insertion order, so the first key is the oldest.
    while (cache.size > maxEntries) cache.delete(cache.keys().next().value as string);
    return value;
  }

  return async function lookup(rawLogin: string): Promise<string | null> {
    const login = rawLogin.toLowerCase();
    if (!LOGIN_RE.test(login)) return null;
    const hit = cache.get(login);
    if (hit && hit.expires > now()) return hit.value;
    let pending = inflight.get(login);
    if (!pending) {
      // A full line: say nothing now, and ask when the viewer writes again.
      if (line.length >= LINE_MAX) return null;
      pending = inTurn(() => ask(login)).finally(() => inflight.delete(login));
      inflight.set(login, pending);
    }
    return pending;
  };
}
