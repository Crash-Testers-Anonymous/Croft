# Example: Custom WebSocket App

A standalone Node script that connects to `core`'s WebSocket API (see
[WebSocket API](../websocket-api.md)), authenticates, subscribes to Twitch/Kick
follow and subscribe events, and prints them — plus a second, shorter
example that triggers an existing action on demand. This is the general
event/command API (`ws://<core host>:4000/ws`), not the overlay-only feed <!-- nosemgrep: javascript.lang.security.detect-insecure-websocket.detect-insecure-websocket -- documents a LAN-only ws:// endpoint (OBS/T.I.T.S./core run without TLS on the local network) -->
(`packages/overlays`) — if you're building a browser-source overlay
instead, use `streamtool.js` per [Overlays](../../features/overlays.md); this page is for
anything else (a bot, a Discord relay you're building outside this repo, a
CLI tool, a companion desktop app).

## Setup

```bash
npm install ws
```

```bash
export CORE_WS_URL=ws://localhost:4000/ws
export CORE_WS_TOKEN=<your CORE_WS_TOKEN from .env>
```

## 1. Connect, auth, subscribe, listen

```js
// listen.mjs
import WebSocket from 'ws';

const url = process.env.CORE_WS_URL ?? 'ws://localhost:4000/ws';
const token = process.env.CORE_WS_TOKEN;

const ws = new WebSocket(url);

// Track pending request ids so we know which response matches which request —
// every request you send can carry an `id`, echoed back verbatim.
const pending = new Map();
let nextId = 1;

function send(request) {
  return new Promise((resolve, reject) => {
    const id = String(nextId++);
    pending.set(id, resolve);
    ws.send(JSON.stringify({ ...request, id }));
    setTimeout(() => {
      if (pending.has(id)) {
        pending.delete(id);
        reject(new Error(`timed out waiting for response to ${request.request}`));
      }
    }, 5000);
  });
}

ws.on('open', async () => {
  console.log('connected');

  if (token) {
    const authResult = await send({ request: 'Auth', token });
    if (authResult.status !== 'ok') {
      console.error('auth failed:', authResult);
      ws.close();
      return;
    }
    console.log('authenticated');
  }

  // "*" for a source's type list subscribes to every event type from it.
  // {"*": ["*"]} — literal "*" for both the source and its type list —
  // subscribes to genuinely everything across every source in one call.
  const subResult = await send({
    request: 'Subscribe',
    events: {
      twitch: ['follow', 'subscribe', 'subscribe.gift'],
      kick: ['follow', 'subscribe'],
    },
  });
  console.log('subscribed:', subResult);
});

ws.on('message', (raw) => {
  const msg = JSON.parse(raw.toString());

  // Responses to a request you sent carry the matching `id` and resolve
  // the pending promise above instead of falling through here.
  if (msg.id && pending.has(msg.id)) {
    pending.get(msg.id)(msg);
    pending.delete(msg.id);
    return;
  }

  // Unprompted event push — matches something you subscribed to.
  if (msg.event && msg.data) {
    const { source, type } = msg.event;
    console.log(`[${source}.${type}]`, msg.data.source.displayName, msg.data.data);
    return;
  }

  // websocket.broadcast action-step messages arrive here too, unwrapped —
  // don't assume every message matches the {event, data} shape above.
  console.log('other message:', msg);
});

ws.on('close', (code, reason) => {
  console.log('closed', code, reason.toString());
});

ws.on('error', (err) => {
  console.error('ws error', err);
});
```

Run it:

```bash
node listen.mjs
```

## 2. Trigger an existing action on demand

`DoAction` runs an action, server-side, against a synthetic triggering event,
and answers when it has finished (at once if the action waits in a queue).
Allow more than the 5 seconds of `send` above if yours has long `delay`
steps. This is useful for a custom control panel button, a Discord
slash command handler, or a scheduled job outside this repo that should
still reuse an action you built in the Dashboard's Actions editor rather
than reimplementing its logic.

```js
// trigger.mjs — same connect/auth boilerplate as above, then inside the
// 'open' handler, after 'authenticated':
const result = await send({
  request: 'DoAction',
  action: { id: 12 }, // the action's id from GET /actions
  args: { note: 'triggered from my external script' }, // becomes the synthetic event's `data`
});
console.log(result); // { status: 'ok', id: '...' }
ws.close();
```

Look up an action's id first via `core`'s REST API
(`GET /actions`, `Authorization: Bearer <SERVICE_TOKEN>` — see
[REST API Reference](../rest-api.md)); the WebSocket API doesn't have
its own action-listing request.

## Notes and gotchas

- **Auth is required before anything else works** if `CORE_WS_TOKEN` is
  set (mandatory in production — see [Environment Variables](../../install/environment-variables.md)).
  Sending `Subscribe`/`DoAction` before a successful `Auth` response fails.
- **`data` in an event push is the full `StreamEvent`**, including its own
  `platform`/`type` — `event.source`/`event.type` at the top level are
  just a convenience mirror of what your subscription matched.
- **Connection cap**: `CORE_WS_MAX_CLIENTS` (default 200) — beyond that,
  new connections are closed immediately with code `1013`. A long-running
  app like this should handle a `close` event by reconnecting with backoff,
  not assume the connection is permanent.
- **Heartbeat**: the server pings every 30s; most WebSocket client
  libraries (including `ws`) reply to pings automatically without any code
  on your end, but if you're hand-rolling frame handling elsewhere, make
  sure pongs actually go out or you'll be disconnected as if you'd gone
  stale.
- **This is not the real Streamer.bot v0.2 wire protocol, verified
  byte-for-byte** — see the caveat on [WebSocket API](../websocket-api.md). If
  you're porting an existing SB-targeting client instead of writing one
  from scratch against this doc, expect to diff field names against a real
  capture if it doesn't connect cleanly.
