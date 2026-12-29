# Example: Custom Dashboard

A small standalone internal control panel — separate from the bundled
Next.js `dashboard` app entirely — that lists your actions, shows the
loyalty leaderboard, and lets you test-fire an action with one click. This
talks directly to `core`'s internal REST API using `SERVICE_TOKEN` (see
[REST API Reference](REST-API-Reference)), which is a different trust model
from [Example: Public API Website](Example-Public-API-Website): this page
is for something you run on your own trusted network (a second monitor
app, a Stream Deck companion web page, an internal ops view) — never
expose `SERVICE_TOKEN` to a browser reachable by the public internet, it
is the same bearer credential every internal service trusts for
everything.

There's no plugin interface for extending the bundled `dashboard` app
itself today (the plugin types are `platform`/`integration`/
`action-step`/`feature` — see [Plugins and SDK](Plugins-and-SDK)) — a custom
dashboard means a separate app like this one, not a page dropped into
`packages/dashboard`.

## Threat model, read this first

`core`'s REST API has one shared bearer token for the entire internal
deployment (`SERVICE_TOKEN`) — it's not scoped, not per-client, and not
revocable without rotating it everywhere. That's fine for
service-to-service calls inside a private network/namespace. It is
**not** fine to embed directly in client-side JS served to a browser
outside that trust boundary. Two safe shapes:

1. **A small backend you control holds the token** and your browser page
   talks to *that* backend, which proxies to `core`. This example uses
   this shape.
2. **A local-only tool** (a script/Electron app/CLI running on your own
   machine, never served over the network) that reads the token from an
   env var or local config file directly — fine, since there's no browser
   trust boundary to cross.

## 1. A tiny proxy backend

`server.mjs` (Node, no framework, for legibility — swap in Express/Fastify
for anything real):

```js
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';

const CORE_URL = process.env.CORE_URL ?? 'http://localhost:4000';
const SERVICE_TOKEN = process.env.SERVICE_TOKEN;
if (!SERVICE_TOKEN) throw new Error('SERVICE_TOKEN is required');

async function coreFetch(path, init = {}) {
  const res = await fetch(`${CORE_URL}${path}`, {
    ...init,
    headers: { ...init.headers, authorization: `Bearer ${SERVICE_TOKEN}` },
  });
  return res;
}

const server = createServer(async (req, res) => {
  // Extremely narrow allowlist — never blindly proxy an arbitrary path a
  // browser client sends; that would hand SERVICE_TOKEN-level access to
  // whoever can reach this server.
  const allowed = {
    'GET /actions': () => coreFetch('/actions'),
    'GET /loyalty/leaderboard': () => coreFetch('/loyalty/leaderboard?limit=10'),
  };

  const key = `${req.method} ${req.url.split('?')[0]}`;

  // Test-fire is parameterized by action id, so handle it as a pattern.
  const testFireMatch = req.method === 'POST' && req.url.match(/^\/actions\/([\w-]+)\/test-fire$/);

  try {
    // The page from step 2. Served from here, so the browser sees one origin.
    if (key === 'GET /') {
      const page = await readFile(new URL('./index.html', import.meta.url));
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(page);
      return;
    }

    let upstream;
    if (testFireMatch) {
      upstream = await coreFetch(`/actions/${testFireMatch[1]}/test-fire`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ data: { triggeredBy: 'custom-dashboard' } }),
      });
    } else if (allowed[key]) {
      upstream = await allowed[key]();
    } else {
      res.writeHead(404).end('not found');
      return;
    }

    const body = await upstream.text();
    res.writeHead(upstream.status, { 'content-type': 'application/json' }).end(body);
  } catch (err) {
    res.writeHead(502).end(JSON.stringify({ error: String(err) }));
  }
});

server.listen(8090, () => console.log('custom dashboard proxy on :8090'));
```

Run it on your trusted network only:

```bash
CORE_URL=http://localhost:4000 SERVICE_TOKEN=<your SERVICE_TOKEN> node server.mjs
```

## 2. The page

Save it as `index.html` next to `server.mjs` and open
`http://localhost:8090/`. It talks only to the proxy above — never to `core`
directly:

```html
<!doctype html>
<html>
<head><meta charset="utf-8"><title>Custom Dashboard</title></head>
<body>
  <h1>Actions</h1>
  <table id="actions-table"><tbody></tbody></table>

  <h1>Leaderboard</h1>
  <ol id="leaderboard"></ol>

  <script>
    const PROXY = ''; // same origin: the proxy serves this page

    async function loadActions() {
      const res = await fetch(`${PROXY}/actions`);
      const actions = await res.json();
      const tbody = document.querySelector('#actions-table tbody');
      tbody.innerHTML = actions
        .map(
          (a) => `<tr>
            <td>${a.name}</td>
            <td>${a.enabled ? 'enabled' : 'disabled'}</td>
            <td><button data-id="${a.id}" class="fire">Test-fire</button></td>
          </tr>`,
        )
        .join('');

      tbody.querySelectorAll('.fire').forEach((btn) => {
        btn.addEventListener('click', async () => {
          btn.disabled = true;
          const res = await fetch(`${PROXY}/actions/${btn.dataset.id}/test-fire`, { method: 'POST' });
          btn.textContent = res.ok ? 'fired ✓' : 'failed';
        });
      });
    }

    async function loadLeaderboard() {
      const res = await fetch(`${PROXY}/loyalty/leaderboard`);
      const rows = await res.json();
      document.getElementById('leaderboard').innerHTML = rows
        .map((r) => `<li>${r.username} — ${r.balance}</li>`)
        .join('');
    }

    loadActions();
    loadLeaderboard();
  </script>
</body>
</html>
```

## Live updates instead of polling

For anything that should update in real time rather than on page load
(new redemptions, chat activity, an action firing from a trigger rather
than your button), don't poll `core`'s REST API — connect to `core`'s
WebSocket API instead and subscribe to the event sources you care about;
see [Example: Custom WebSocket App](Example-Custom-WebSocket-App). The two
approaches compose fine in one page: REST for the initial load and
one-off actions (as above), WebSocket for the live feed.

## Variations

- **Read-only ops view**: drop the test-fire button, add more `GET`
  passthroughs (`/variables`, `/queue`, `/store`) to the proxy's allowlist
  for a single-glance status page.
- **Stream Deck / hardware trigger**: point a Stream Deck's "Website"/
  "API request" action at the proxy's test-fire route directly (Stream
  Deck plugins run locally, same trust boundary as the proxy) instead of
  building a web page at all.
- **Multiple operators**: if more than one person needs access, put real
  auth in front of the proxy (it currently has none) — this example
  intentionally keeps auth out to stay focused on the `core` API calls;
  don't ship it as-is to anything beyond a single trusted user on a
  private network.
