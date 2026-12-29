/** Which release this is, and whether there is a newer one. GitHub is asked by the server, a few
 * times a day, and hears nothing about this install. */
export const RELEASES_URL = 'https://github.com/Crash-Testers-Anonymous/Croft/releases';
const LATEST_URL = 'https://api.github.com/repos/Crash-Testers-Anonymous/Croft/releases/latest';
const ASK_EVERY_MS = 6 * 60 * 60 * 1000;

let latest: string | null = null;
let askedAt = 0;

const parts = (version: string) =>
  /^v(\d+)\.(\d+)\.(\d+)$/.exec(version)?.slice(1).map(Number) ?? null;

function isNewer(version: string, than: string): boolean {
  const [a, b] = [parts(version), parts(than)];
  if (!a || !b) return false;
  const i = a.findIndex((n, at) => n !== b[at]);
  return i >= 0 && a[i] > b[i];
}

async function ask(): Promise<void> {
  const res = await fetch(LATEST_URL, { cache: 'no-store', signal: AbortSignal.timeout(5_000) });
  if (!res.ok) return;
  const { tag_name } = (await res.json()) as { tag_name?: unknown };
  if (typeof tag_name === 'string') latest = tag_name;
}

/** Never waits for GitHub: a page shows what the last answer was. */
export function versionStatus(): { current: string; update: string | null } {
  const current = process.env.CROFT_VERSION;
  if (!current || !parts(current)) return { current: 'own build', update: null };
  if (process.env.UPDATE_CHECK === 'false') return { current, update: null };
  if (Date.now() - askedAt > ASK_EVERY_MS) {
    askedAt = Date.now();
    ask().catch(() => {}); // offline is fine: asked again later
  }
  return { current, update: latest && isNewer(latest, current) ? latest : null };
}
