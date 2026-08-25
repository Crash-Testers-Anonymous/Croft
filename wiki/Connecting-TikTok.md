# Connecting TikTok

TikTok LIVE has no public API, so there's no OAuth step here — the
`tiktok` connector uses
[`tiktok-live-connector`](https://www.npmjs.com/package/tiktok-live-connector)
against the public LIVE room for a given username, the same way most
third-party TikTok LIVE tools do.

## Setup

1. In the dashboard's Platforms page, under **TikTok**, enter the
   streamer's **TikTok username**.
2. **Session ID** is optional — only needed for age-restricted or private
   rooms. If you need it: log into TikTok in a browser, open dev tools →
   Application/Storage → Cookies, and copy the `sessionid` (or `ttwid`)
   cookie value. It's stored encrypted, same as every other credential
   (`SECRETS_KEY`-backed AES-256-GCM).
3. Save. The connector picks up the room automatically whenever that
   username goes live — no separate "authorize" step, since there's nothing
   to authorize.

## What the connector does

`packages/tiktok`:

- Connects to the public LIVE room via `tiktok-live-connector` and
  reconnects with backoff when the stream isn't live yet or drops — see
  `packages/tiktok/src/connection-manager.ts` / `backoff.ts`.
- Normalizes chat, gifts, follows, likes, and shares into `StreamEvent`s —
  gifts are combo-buffered (`gift-combo-buffer.ts`) so a rapid gift streak
  doesn't fire one event per unit.
- No outbound moderation/chat-send capability — TikTok LIVE's public
  interface is read-only from the outside, so there's nothing for `core`'s
  action steps to command back to this connector.

## Troubleshooting

- **Connector never connects**: the room only exists while the streamer is
  actually live — the connector retries with backoff rather than erroring,
  check `docker compose logs -f tiktok` to see reconnect attempts.
- **Private/age-restricted room**: needs the session cookie (see above);
  without it you'll only get public rooms.
