# Overlays

The points game overlays and their commands are listed in
[SETUP.md](../install/setup-guide.md#23-points-games-and-the-prize-wheel).

## Adding an overlay with settings

1. Add `packages/overlays/public/overlays/<name>/index.html`. Transparent background;
   `streamtool.js` is injected for you. Viewer text goes in `textContent`, never `innerHTML`.
2. In `packages/overlays/src/registry.ts` (the subathon, goals, event list, labels and screens
   overlays are in `stream-info-registry.ts`), add one entry each to `BUILTIN_EVENT_TYPES` (the events
   it receives), `DEFAULT_TEST_EVENTS` (what "Test fire" sends) and `OVERLAY_SETTINGS`.
3. Read the settings in the page:

   ```js
   streamtool.settings((s) => {
     banner.textContent = s.title; // called now and again after every change in the dashboard
   });
   ```

That is all: the dashboard's Overlays page draws the form, the value is validated and stored
(table `overlay_settings`) and pushed to open overlays.

### Field types

Each field has `key`, `label`, optional `hint`, `type` and `default`.

| `type` | Extra | Value in the overlay |
|---|---|---|
| `text` | `maxLength` (500) | string |
| `number` | `min`, `max`, `integer` (whole numbers only) | number |
| `colour` | | `#rrggbb` |
| `choice` | `options` | one of the options |
| `switch` | | boolean |
| `list` | `maxItems` (100); each entry at most 200 characters | array of strings |
| `file` | `accept`: `image`, `sound` or `video`; `default: ''` | asset URL, or `''` |

Give every field a default that keeps the overlay harmless. A URL parameter with the same name
overrides the dashboard value (`?seconds=8&colour=ff1493`; lists are comma separated, file fields
cannot be overridden). Do not use `token` as a key.

## Files

Uploaded on the Overlays page: png, jpg, gif, webp (10MB), mp3, wav, ogg (10MB), mp4, webm (50MB).
The content must match the extension; SVG is not accepted. They are stored in `assets/` on the
clips volume and served from `/overlays/assets/files/<name>` without a token.

## REST

Served by the overlays service; writes need the overlays token.

| | |
|---|---|
| `GET /overlays/settings` | every overlay's schema and values |
| `POST /overlays/settings/<name>` | save some or all values |
| `GET`/`POST /overlays/assets` | list, upload (multipart field `file`) |
| `DELETE /overlays/assets/<id>` | delete |

## Helpers other features use

- `getLiveSession(db)` / `isLive(db, platform?)` in `packages/core/src/stream-session.ts`.
- A viewer's first message of the stream: trigger on the `chat.first_message` event (a condition
  naming that event type), or use `isFirstMessage(event)` in `packages/core/src/first-message.ts`.
- Twitch permissions: `hasTwitchScope(db, scope)` from `@streamtool/db`. In the twitch service,
  register EventSub types that need a newer scope with `registerScoped(scope, ...)`.
