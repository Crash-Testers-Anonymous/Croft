# Connecting a game or mod to game effects

A mod connects to Croft over a WebSocket, says which effects it has, and carries them out when a
viewer paid. [examples/game-mod.mjs](examples/game-mod.mjs) is a complete client in 70 lines.

Do not build this for online games with anti-cheat.

## Connect

- Address: `wss://<your overlays address>/overlays/game-link` (`ws://` on your own network). It is the
  same address your OBS browser sources use.
- Token: on the dashboard under Game Effects, add "Another game with a mod" and press "New token". It
  belongs to that one game. A new token stops the old one.
- All messages are JSON text of at most 64 KB. The token goes in the first message, not in the address.

The first message, within 5 seconds:

```json
{
  "type": "hello",
  "protocol": 1,
  "token": "...",
  "name": "My mod 1.0",
  "effects": [
    {
      "key": "low_gravity",
      "name": "Low gravity",
      "description": "Everything floats.",
      "kind": "good",
      "seconds": 30,
      "params": [
        { "name": "size", "label": "Size", "type": "choice", "options": ["small", "big"], "default": "small" },
        { "name": "count", "label": "How many", "type": "int", "min": 1, "max": 5, "default": 1 }
      ]
    }
  ]
}
```

- `key`: small letters, numbers and `_`, at most 32, starting with a letter. `name` is at most 60
  characters, `description` 200. `kind`: `good`, `bad` or `neutral`.
- `seconds`: 0 for something that happens at once, up to 3600 for something with a length.
- `params` is optional: values a viewer may pick, at most 5, of the type `choice` or `int`. A choice has at
  most 50 options, with only letters, numbers and `_ . : -`. Every value needs a `default`.
- At most 100 effects. A wrong one is left out, the others stay.

Croft answers `{"type":"welcome","protocol":1,"game":"..."}`. The streamer then presses "Get effects from
the mod"; new effects start switched off until they have a price.

## Messages from Croft

Answer each one within 10 seconds, with its `id`:

```json
{ "type": "result", "id": "...", "ok": true }
{ "type": "result", "id": "...", "ok": false, "error": "you are in a menu", "touched": false }
```

`ok: true` means it really happened in the game. With `ok: false` the viewer gets their payment back and
sees `error` (at most 200 characters). Say `touched: true` when part of it did happen, then Croft sends a
`stop` for an effect with a length. No answer in time counts as `ok: false` with `touched: true`.

| Message | What to do |
|---|---|
| `{"type":"start","id","request","effect","values","players","seconds"}` | Start the effect. `values` only has values from your own list. `players` are the names the streamer filled in; it can be empty. |
| `{"type":"stop","id","request","effect"}` | End the effect that started with the same `request`. Answer `ok` also when it was already over. It is repeated until you do. |
| `{"type":"check","id"}` | Answer `ok`. The streamer pressed "Check connection". |

Croft keeps the time and sends `stop`. After a crash or a reconnect it sends it again, so an effect does
not stay on. Names and messages of viewers are never sent to a mod.

## Closing codes

| Code | Meaning |
|---|---|
| 4000 | a newer connection of the same game took over |
| 4001 | no hello, or the token does not work (any more) |
| 4002 | not JSON |
| 4003 | another protocol version |
| 1001 | Croft is restarting |
| 1011 | something went wrong at Croft's side |

Reconnect after a few seconds, except with 4000 and 4001. Croft sends WebSocket pings every 20 seconds.

## The key press helper

The desktop app (StreamTool Overlay) uses the same connection. Instead of `start` it gets:

```json
{ "type": "keys", "id": "...", "request": 12, "seconds": 0, "keys": [{ "key": "c", "holdMs": 200, "times": 1, "gapMs": 100 }] }
```

It checks everything again itself: only single keys from a fixed list (letters, numbers, space, shift,
tab, escape, arrows), only the ones ticked in the app, at most 30 seconds, and only while the named
window is in front. It is off after every start of the app.
