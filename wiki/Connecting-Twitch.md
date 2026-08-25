# Connecting Twitch

Twitch requires **your own** Twitch Developer application — streamtool
never ships a shared OAuth client, so every install draws against its own
rate limits, and no third party ever sees your credentials.

## 1. Register a Twitch Developer app

1. Go to [dev.twitch.tv/console](https://dev.twitch.tv/console) → **Register
   Your Application**.
2. **Category**: "Chat Bot" or "Application Integration" both work.
3. **OAuth Redirect URLs**: open the dashboard's **Platforms** page
   (`/platforms`) — it shows the exact redirect URI to paste, derived from
   `DASHBOARD_PUBLIC_URL`:

   ```
   <your dashboard origin>/api/platforms/twitch/connect/callback
   ```

4. Save, then copy the **Client ID** and generate a **Client Secret**.

## 2. Save the app and authorize

1. In the dashboard's Platforms page, paste the Client ID/Secret into the
   Twitch form and **Save Twitch app**.
2. Click **Authorize** under "Streamer" and log in as your main channel.
3. Optionally click **Authorize** under "Bot account" and log in as a
   separate bot account, so chat messages/mod actions don't come from your
   main login. **One app authorizes both roles** — Twitch, unlike YouTube,
   doesn't need a second OAuth client for the bot (see
   `packages/twitch/src/auth.ts`: the bot row's own client id/secret fields
   are never read).

## Scopes

The connector requests these automatically — nothing to configure on the
Twitch console side:

```
chat:read
chat:edit
channel:manage:broadcast
channel:manage:predictions
channel:manage:polls
channel:manage:redemptions
channel:read:redemptions
clips:edit
moderator:manage:banned_users
moderator:manage:chat_messages
moderator:manage:shoutouts
moderator:read:followers
user:read:email
```

That's what enables EventSub subscriptions, chat read/write, moderation
actions (ban/timeout/delete/shoutout), predictions/polls, channel point
redemptions, and clip creation.

## What the connector does

`packages/twitch` (see the root [Architecture](Architecture) page for how
this fits the rest of the stack):

- Subscribes to Twitch **EventSub** for follow, subscribe, cheer, raid, ban,
  timeout, message delete, predictions, polls, and hype train events, and
  normalizes each into a `StreamEvent`.
- Connects to chat (IRC-over-WebSocket) for `chat.message`/`chat.command`
  events and to send messages back out.
- Exposes a small REST API for the channel-point **rewards** it manages —
  see [REST API Reference](REST-API-Reference).
- Listens on `streamtool:commands` (target `twitch`) for outbound commands
  from `core`'s action steps — `chat.send`, moderation actions, etc.

## Troubleshooting

- **Redirect URI mismatch**: `DASHBOARD_PUBLIC_URL` must be set to your real
  dashboard origin *before* you register the app — the URI Twitch checks is
  an exact match.
- **Re-authorizing**: click "Re-authorize" on the Platforms page any time —
  useful if scopes change or a token gets revoked.
- Logs: `docker compose logs -f twitch`.
