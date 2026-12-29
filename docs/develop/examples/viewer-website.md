# Example: Public API Website

A single static HTML page, hosted on its own address, that shows a
channel's chat commands to anyone, and a viewer's own points once they log
in with Twitch — built entirely against `public-api`
(see [REST API Reference](../rest-api.md)), the one service in this
stack meant to be reachable by an anonymous internet client.

## 1. Configure `public-api` for this

You need a **separate** Twitch Developer app from the streamer's
broadcaster app (identity-only, no channel scopes) — see
[Environment Variables](../../install/environment-variables.md)'s `TWITCH_VIEWER_*` section.

```bash
TWITCH_VIEWER_CLIENT_ID=...
TWITCH_VIEWER_CLIENT_SECRET=...
TWITCH_VIEWER_REDIRECT_URI=https://api.mysite.example/auth/twitch/callback
PUBLIC_API_SESSION_SECRET=...               # signs the session cookie: openssl rand -base64 32
PUBLIC_API_ORIGINS=https://mysite.example   # your static site's exact origin
```

`PUBLIC_API_ORIGINS` is what makes cross-origin `credentials: 'include'`
fetches from `https://mysite.example` work at all — without your exact
origin in that comma-separated allowlist, the browser keeps the answers from
your page, fail-closed. The public reads (`/commands`, `/leaderboard`) need it
too.

The session cookie is `SameSite=Lax`: the login part below only works when the page and `public-api` are on
the same site (`mysite.example` and `api.mysite.example`). For a page on another domain, see "A website for
your viewers" in `docs/install/setup-guide.md`.

## 2. The page

`index.html` — no build step, no framework, just to keep the example
legible; swap in whatever front-end stack you actually use, the API calls
are the part that matters:

```html
<!doctype html>
<html>
<head><meta charset="utf-8"><title>My Stream</title></head>
<body>
  <div id="viewer-area">
    <a id="login-link" href="#">Log in with Twitch</a>
  </div>

  <h2>Commands</h2>
  <ul id="commands-list"></ul>

  <h2>Leaderboard</h2>
  <ol id="leaderboard-list"></ol>

  <script>
    const API = 'https://api.mysite.example';

    async function loadViewer() {
      const res = await fetch(`${API}/me`, { credentials: 'include' });
      const area = document.getElementById('viewer-area');

      if (res.status === 401) {
        // Not signed in — /me returns 401 JSON, not a 200 with null.
        const loginUrl = `${API}/auth/twitch/login?redirect=${encodeURIComponent(location.href)}`;
        area.innerHTML = `<a href="${loginUrl}">Log in with Twitch</a>`;
        return;
      }

      const viewer = await res.json(); // { platform, userId, username, displayName, avatarUrl? }
      const pointsRes = await fetch(`${API}/me/points`, { credentials: 'include' });
      const { balance } = await pointsRes.json();

      area.innerHTML = `
        <img src="${viewer.avatarUrl ?? ''}" width="32" height="32" alt="">
        Logged in as <strong>${viewer.displayName}</strong> — ${balance} points
        <button id="logout">Log out</button>
      `;
      document.getElementById('logout').addEventListener('click', async () => {
        await fetch(`${API}/auth/logout`, { method: 'POST', credentials: 'include' });
        location.reload();
      });
    }

    async function loadCommands() {
      const res = await fetch(`${API}/commands`); // public, no credentials needed
      const commands = await res.json();
      const list = document.getElementById('commands-list');
      list.innerHTML = commands
        .map((c) => `<li><code>!${c.command}</code> — ${c.description ?? c.actionName}</li>`)
        .join('');
    }

    async function loadLeaderboard() {
      const res = await fetch(`${API}/leaderboard?limit=10`);
      const rows = await res.json();
      const list = document.getElementById('leaderboard-list');
      list.innerHTML = rows
        .map((r) => `<li>${r.username} — ${r.balance}</li>`)
        .join('');
    }

    loadViewer();
    loadCommands();
    loadLeaderboard();
  </script>
</body>
</html>
```

## Notes

- **`/commands` is not the redemption store.** It's derived from `core`'s
  action triggers and holds only what a viewer can use: switched on, one
  literal name, and not for moderators or the broadcaster. A command with a
  condition that makes this unclear (an OR, a variable, a regex) is left out,
  so every entry has a `command`. `userLevel` (`follower`, `subscriber`,
  `vip`) says who may use it; `null` is everyone.
- **Caching**: `/leaderboard`, `/store`, `/songqueue`, and `/commands` are
  served from an in-memory cache on `public-api` (`PUBLIC_API_CACHE_TTL_MS`,
  default 20s) — don't expect sub-second freshness, and don't poll faster
  than that TTL, it won't get you newer data.
- **Rate limits**: every route except `/health` and `/ready` is limited per-IP
  (`PUBLIC_API_RATE_LIMIT_MAX` per `PUBLIC_API_RATE_LIMIT_WINDOW_MS`,
  default 60 requests / 60s). A 429 response carries a `retry-after`
  header — back off using it rather than retrying immediately.
- **This page must be served over the exact origin you put in
  `PUBLIC_API_ORIGINS`.** `http://` vs `https://`, a different subdomain,
  or a different port all count as a different origin.
- Redeeming a store item or joining the song queue both need a signed-in
  viewer — `POST /store/:itemId/redeem` and `POST /songqueue` return `401`
  the same way `/me` does if the session cookie isn't present/valid; check
  status codes, don't assume a 200.
