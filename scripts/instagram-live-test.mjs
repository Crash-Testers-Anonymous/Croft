/**
 * STREAM-91: can Croft read an Instagram Live's chat with a session cookie, the way instagram.com
 * itself does? Reads only, never posts, and stops at the first sign that Instagram objects.
 *
 *   IG_SESSIONID=... node scripts/instagram-live-test.mjs <username that goes live> [minutes]
 *
 * Prints messages with the names masked. Never prints the cookie.
 */
const BASE = 'https://www.instagram.com';
const [username, minutes = '10'] = process.argv.slice(2);
const sessionId = process.env.IG_SESSIONID?.trim();
if (!username || !/^[\w.]{1,30}$/.test(username)) {
  console.error('Usage: node scripts/instagram-live-test.mjs <username> [minutes]');
  process.exit(2);
}

const cookies = new Map();
if (sessionId) {
  cookies.set('sessionid', sessionId);
  cookies.set('ds_user_id', decodeURIComponent(sessionId).split(':')[0]);
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const time = () => new Date().toLocaleTimeString('en-US', { timeZone: 'America/Los_Angeles' });
const log = (...text) => console.log(time(), ...text);
const mask = (name) => `${String(name ?? '?').slice(0, 2)}***`;

/** Instagram wants something from the person: carrying on would only make it worse. */
class Stop extends Error {}

async function request(path, init = {}) {
  const res = await fetch(BASE + path, {
    ...init,
    redirect: 'manual',
    signal: AbortSignal.timeout(15_000),
    headers: {
      // What instagram.com's own page sends with these requests.
      'x-ig-app-id': '936619743392459',
      'x-requested-with': 'XMLHttpRequest',
      'x-csrftoken': cookies.get('csrftoken') ?? '',
      referer: `${BASE}/${username}/live/`,
      cookie: [...cookies].map(([k, v]) => `${k}=${v}`).join('; '),
      ...(process.env.IG_USER_AGENT ? { 'user-agent': process.env.IG_USER_AGENT } : {}),
      ...init.headers,
    },
  });
  for (const line of res.headers.getSetCookie()) {
    const [, name, value] = line.match(/^([^=]+)=([^;]*)/) ?? [];
    if (name === 'csrftoken' || name === 'mid' || name === 'ig_did') cookies.set(name, value);
    if (name === 'sessionid' && sessionId && (!value || value === '""')) {
      throw new Stop('Instagram ended this session: the cookie is no longer valid.');
    }
  }
  const to = res.headers.get('location') ?? '';
  if (/challenge|checkpoint|suspended/.test(to)) {
    throw new Stop(
      'Instagram wants this account to confirm itself. Open Instagram in the browser.',
    );
  }
  if (/accounts\/login/.test(to)) throw new Stop('Instagram asks for a login here.');
  if (res.status === 429) throw new Stop('Instagram says: too many requests.');
  const text = await res.text();
  if (/"(checkpoint_required|challenge_required|login_required)"/.test(text.slice(0, 2000))) {
    throw new Stop('Instagram wants a login or a confirmation for this account.');
  }
  return { status: res.status, to, text };
}

async function json(path, init) {
  const { status, text } = await request(path, init);
  try {
    return { status, body: JSON.parse(text) };
  } catch {
    return { status, body: null };
  }
}

async function findBroadcast() {
  const page = await request(`/${username}/live/`);
  const id = page.text.match(/"broadcast_id"\s*:\s*"?(\d{10,})"?/)?.[1] ?? null;
  return { id, status: page.status, size: page.text.length, to: page.to };
}

/** The names of the fields and their types, without anybody's data. */
const shape = (o) =>
  Object.fromEntries(
    Object.entries(o ?? {}).map(([k, v]) => [k, Array.isArray(v) ? `list(${v.length})` : typeof v]),
  );

async function main() {
  const until = Date.now() + Number(minutes) * 60_000;
  const home = await request('/');
  log(`instagram.com answers ${home.status}; cookie ${sessionId ? 'given' : 'NOT given'}`);

  let broadcast;
  for (;;) {
    broadcast = await findBroadcast();
    if (broadcast.id) break;
    log(`no live found (status ${broadcast.status}, ${broadcast.size} bytes ${broadcast.to})`);
    if (!sessionId || Date.now() > until) return;
    await sleep(20_000);
  }
  log('live found, reading chat');

  const seen = new Set();
  const delays = [];
  let last = 0;
  let failures = 0;
  let viewers = null;
  for (let tick = 0; Date.now() < until; tick++) {
    const query = last ? `?last_comment_ts=${last}` : '';
    const { status, body } = await json(`/api/v1/live/${broadcast.id}/get_comment/${query}`);
    if (body?.status !== 'ok') {
      log(`comments: status ${status}, ${body?.message ?? 'no JSON'}`);
      if (++failures >= 3) throw new Stop('Three failures in a row.');
    } else {
      failures = 0;
      if (tick === 0) log('answer has', JSON.stringify(shape(body)));
      for (const kind of ['comments', 'system_comments']) {
        for (const c of body[kind] ?? []) {
          const id = String(c.pk ?? c.strong_id__ ?? '');
          if (!id || seen.has(id)) continue;
          if (![...seen].length) log(`a ${kind} entry has`, JSON.stringify(shape(c)));
          seen.add(id);
          last = Math.max(last, Math.floor(c.created_at ?? 0));
          const delay = Date.now() / 1000 - c.created_at;
          delays.push(delay);
          log(`[${kind}] ${mask(c.user?.username)}: ${c.text} (${delay.toFixed(1)} s ago)`);
        }
      }
    }
    if (tick % 4 === 0) {
      const beat = await json(`/api/v1/live/${broadcast.id}/heartbeat_and_get_viewer_count/`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
      });
      if (tick === 0) log('viewer answer has', JSON.stringify(shape(beat.body)));
      if (beat.body?.viewer_count !== viewers) {
        viewers = beat.body?.viewer_count;
        log(`viewers: ${viewers}`);
      }
      if (beat.body?.broadcast_status && beat.body.broadcast_status !== 'active') {
        log(`broadcast status: ${beat.body.broadcast_status}`);
        if (/stopped|ended/.test(beat.body.broadcast_status)) break;
      }
    }
    await sleep(3_000);
  }
  log(
    `done: ${seen.size} messages, ${delays.length ? Math.max(...delays).toFixed(1) : '-'} s slowest`,
  );
}

main().catch((err) => {
  log(err instanceof Stop ? `STOPPED: ${err.message}` : `failed: ${err.message}`);
  process.exitCode = 1;
});
