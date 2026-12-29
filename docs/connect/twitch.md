# Connecting Twitch

Twitch requires **your own** Twitch Developer application — streamtool
never ships a shared OAuth client, so every install draws against its own
rate limits, and no third party ever sees your credentials.

## 1. Register a Twitch Developer app

1. Go to [dev.twitch.tv/console](https://dev.twitch.tv/console) → **Register
   Your Application**.
2. **Category**: "Chat Bot" or "Application Integration" both work.
3. **OAuth Redirect URLs**: open the dashboard's **Platforms** page
   (`/platforms`) — it shows the two exact redirect URIs to paste, derived
   from `DASHBOARD_PUBLIC_URL`. Add both: the first connects accounts, the
   second is for the "Twitch" button on the login page:

   ```
   <your dashboard origin>/api/platforms/twitch/connect/callback
   <your dashboard origin>/api/auth/twitch/callback
   ```

   Playing Game Effects with a guest streamer needs a third
   one, `<your viewer site>/guest/callback`; the guest page shows it.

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
   are never read). Make the bot a moderator of your channel (`/mod <bot>`):
   without it, timeouts, bans, message deletions and shoutouts are skipped.

You need the owner or editor role for this. The connector picks up a new or
changed account within 30 seconds, no restart needed. The switch on each
account card pauses the account without disconnecting it.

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
channel:read:ads
channel:manage:raids
channel:manage:vips
moderator:manage:shield_mode
moderator:manage:chat_settings
moderator:manage:announcements
user:read:follows
bits:read
channel:read:subscriptions
channel:read:goals
channel:read:hype_train
channel:moderate
moderator:read:chatters
moderation:read
```

That's what enables EventSub subscriptions, chat read/write, moderation
actions (ban/timeout/delete/shoutout), predictions/polls, channel point
redemptions, clip creation, raids, ad breaks, temporary VIP, shield mode
and watch time. The list lives in `packages/shared/src/twitch-scopes.ts`.

If an account was connected before a scope was added, the Platforms page
shows "Reconnect Twitch to turn on: ..." with the features that are off.
Click **Reconnect** once; everything else keeps working until you do.

## What the connector does

`packages/twitch` (see the root [Architecture](../develop/architecture.md) page for how
this fits the rest of the stack):

- Subscribes to Twitch **EventSub** for follow, subscribe (new, gifted,
  resub), cheer, raid, channel point redemption, stream online/offline,
  title/category change, ad break, VIP removal, unban, predictions, polls,
  and hype train events, and normalizes each into a `StreamEvent`.
- Connects to chat (IRC-over-WebSocket) for `chat.message`/`chat.command`,
  ban, timeout, message delete, chat clear and viewer join/leave events, and
  to send messages back out.
- Exposes a small REST API, mainly for the channel-point **rewards** it
  manages — see [REST API Reference](../develop/rest-api.md).
- Listens on `streamtool:commands` (target `twitch`) for outbound commands
  from `core`'s action steps — `chat.send`, moderation actions, etc.

## Troubleshooting

- **Redirect URI mismatch**: `DASHBOARD_PUBLIC_URL` must be set to your real
  dashboard origin *before* you register the app — the URI Twitch checks is
  an exact match.
- **Login page's Twitch button fails, connecting accounts works**: the second
  redirect URI (`/api/auth/twitch/callback`) is not registered.
- **Mod actions do nothing**: with a separate bot account, check that the bot
  is a moderator; the log says "bot account is not a moderator".
- **Re-authorizing**: click "Re-authorize" on the Platforms page any time —
  useful if scopes change or a token gets revoked.
- Logs: `docker compose logs -f twitch`.
