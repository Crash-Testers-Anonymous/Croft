# WebSocket API

Two independent WebSocket servers in the stack — `core`'s (a general
event/command API, Streamer.bot v0.2-compatible) and `overlays`' (purely
for feeding browser-source overlays). They are not the same protocol and
don't share connections. `overlays` also has a third endpoint,
`/overlays/game-link`, for game mods: see `docs/develop/game-mod-protocol.md`.

## `core` — `/ws`

Implements the general shape of the Streamer.bot v0.2 JSON protocol
(subscribe by event source/type, broadcast matching events, request/
response action triggering, token auth) closely enough for existing
SB-targeting tools to be adaptable with minimal changes.

> **Caveat** (from `packages/core/src/ws.ts`): exact wire-format
> byte-for-byte parity with real Streamer.bot v0.2 clients hasn't been
> verified against an actual SB client library. The subscribe/broadcast/
> auth model is right; if you're porting existing SB WebSocket code and it
> doesn't connect cleanly, capture a session from a real Streamer.bot
> instance and compare field names.

### Connecting and auth

Connect to `ws://<core host>:4000/ws`. If `CORE_WS_TOKEN` is set (required <!-- nosemgrep: javascript.lang.security.detect-insecure-websocket.detect-insecure-websocket -- documents a LAN-only ws:// endpoint (OBS/T.I.T.S./core run without TLS on the local network) -->
in production — see [Environment Variables](../install/environment-variables.md)), you
must authenticate before anything else works:

```json
→ {"request": "Auth", "token": "<CORE_WS_TOKEN>", "id": "1"}
← {"status": "ok", "id": "1"}
```

Every request may include an `id` — echoed back in the response so you can
correlate request/response pairs on a single connection. A message can be at
most 1 MB. A wrong token gives `{"status": "error"}`, and any other request
before a successful `Auth` gives `error: "not authenticated"`; the connection
stays open in both cases.

### Requests

| `request` | Body | Response |
|---|---|---|
| `Auth` | `{ token }` | `{ status: 'ok' \| 'error', id }` |
| `Subscribe` | `{ events: { "<source>": ["<type>", ...] } }` — use `"*"` for a type to subscribe to every type from that source | `{ status: 'ok', id }` |
| `Unsubscribe` | same shape as `Subscribe` | `{ status: 'ok', id }` |
| `DoAction` | `{ action: { id: <actionId> }, args?: {...} }` | `{ status: 'ok', id }` — sent when the action has finished, or at once if it has to wait in a queue; `args` becomes the synthetic triggering event's `data`. An id that doesn't exist, or a step that fails, also gives `ok`: look at Run History |

Anything else returns `{ status: 'error', error: 'unknown request "..."', id }`.

Subscriptions are internally tracked as `"<source>.<type>"` strings (e.g.
`"twitch.follow"`), or `"<source>.*"` for a source-wide wildcard.
`{"events": {"*": ["*"]}}` — literal `"*"` as both the source key and its
type — subscribes to genuinely everything, across every source, in one
call. Any other use of `"*"` as a source key (e.g. `{"*": ["follow"]}`) is
not meaningful and won't match anything; the global wildcard only fires
when both the source and its type list are exactly `"*"`.

### Receiving events

Once subscribed, matching `StreamEvent`s (see [Architecture](architecture.md)
for the schema) arrive unprompted:

```json
{
  "event": { "source": "twitch", "type": "follow" },
  "data": { "id": "...", "timestamp": "...", "platform": "twitch", "type": "follow", "source": {...}, "data": {...} }
}
```

`data` is the full `StreamEvent`, including its own `platform`/`type`
fields — `event.source`/`event.type` at the top level are a convenience
shortcut mirroring what your subscription matched against.

### `websocket.broadcast` messages

The `websocket.broadcast` action step (see
[Action Steps Reference](../features/action-steps.md)) sends its `payload`
verbatim to **every authenticated client, regardless of subscriptions** —
not wrapped in the `{event, data}` shape above. If you're building a client
that also uses this step, don't assume every incoming message matches the
`Subscribe`-driven shape.

### Connection limits and heartbeat

- `CORE_WS_MAX_CLIENTS` (default 200) — connections beyond this are closed
  immediately with code 1013.
- Server pings every 30s; a client that doesn't `pong` before the next tick
  is terminated (handles half-open TCP, e.g. a sleeping machine).

## `overlays` — `/overlays/:name/ws` and `/overlays/user/:name/ws`

Purpose-built for browser-source overlays — no auth handshake, no
subscribe/unsubscribe, no request/response. Each overlay name gets its own
fixed, server-side event-type filter; a user overlay gets every event (see
[Overlays](../features/overlays.md)).

### Connecting

- `ws://<overlays host>:4007/overlays/alert-box/ws` <!-- nosemgrep: javascript.lang.security.detect-insecure-websocket.detect-insecure-websocket -- documents a LAN-only ws:// endpoint (OBS/T.I.T.S./core run without TLS on the local network) -->
- `ws://<overlays host>:4007/overlays/user/<custom-name>/ws` <!-- nosemgrep: javascript.lang.security.detect-insecure-websocket.detect-insecure-websocket -- documents a LAN-only ws:// endpoint (OBS/T.I.T.S./core run without TLS on the local network) -->

Append `?token=<OVERLAYS_TOKEN>` if that's set (required in production). Two other
checks happen at the WS upgrade, both closing the raw socket (no JSON error, just a TCP
close) rather than accepting then erroring:

- **Same-origin check**: a request with an `Origin` header that doesn't
  match the `Host` header is rejected — WebSocket is exempt from CORS, so
  this is the only thing stopping some other website's JS from opening a
  connection directly. Requests with no `Origin` (OBS's embedded browser
  source, curl, non-browser clients) are allowed through since there's
  nothing to compare.
- **Unknown overlay name**: rejected rather than silently accumulating
  server state for a name that doesn't exist.

### Messages (server → client only)

```json
{"kind": "config", "config": {"overlay": "alert-box"}}
```
Sent once, immediately on connect.

```json
{"kind": "settings", "settings": { /* key: value */ }, "types": { /* key: field type */ }}
```
The overlay's settings from the dashboard, sent on connect and after every
change. A user overlay doesn't get this message.

```json
{"kind": "event", "event": { /* StreamEvent, minus `raw` */ }}
```
Sent for every event matching this overlay's filter, or pushed directly via
the `overlay.trigger` action step / tip-cup total updates / the dashboard's
test-fire button. `raw` is always stripped before it reaches the browser —
see [Architecture](architecture.md) for why. A `userId` that contains an e-mail
address is replaced by a stable hash.

There is no client → server message type — this is a push-only feed, and
anything a client sends is ignored. The
`streamtool.js` helper (see [Overlays](../features/overlays.md)) is a thin wrapper around
this exact protocol if you'd rather not hand-roll a client.

### Heartbeat

Same pattern as `core`'s WS — 30s ping, terminate on a missed pong.
