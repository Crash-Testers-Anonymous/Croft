# Connecting Kick

> ⚠️ **Unverified against a live Kick account.** Every file in
> `packages/kick` (`auth.ts`, `api.ts`, `webhook-signature.ts`,
> `normalize.ts`) carries an explicit header comment saying so — endpoint
> paths, header names, payload shapes, and scopes here were built from
> Kick's public developer docs, not exercised against a real Kick
> Developer app or a live webhook delivery. Treat this page as "best
> current understanding," not a confirmed-working guide the way
> [Connecting Twitch](twitch.md)/[Connecting YouTube](youtube.md)
> are. If something below doesn't match what Kick's dashboard actually
> shows you, the code (`packages/kick/src`) and Kick's own docs win — and
> please report the mismatch.

Kick is a full platform connector (`packages/kick`), not a webhook-only
integration — it used to be listed in [Integrations](../features/integrations.md), it
isn't anymore. It follows the same "bring your own OAuth app, no shared
credentials or quota" model as every other platform in this stack.

## 1. Register a Kick Developer app

1. Go to [Kick's developer settings](https://kick.com/settings/developer) and
   create an application (see Kick's own docs for the current flow — this
   changes more often than Twitch's).
2. **Redirect URI**: the Dashboard's Platforms page shows the exact value
   to paste, derived from `DASHBOARD_PUBLIC_URL`:

   ```
   <your dashboard origin>/api/platforms/kick/connect/callback
   ```

3. **Webhook URL**: Kick sends every event, chat included, to one address
   that you set on the app. It must reach the `kick` service's `/webhook`
   route from the internet:

   ```
   https://<your public kick address>/webhook
   ```

   Neither `docker-compose.yml` (port 4009 is bound to `127.0.0.1`) nor the
   Helm chart's Ingress exposes this route, so put a reverse proxy or tunnel
   in front of it, for `/webhook` only.
4. Copy the **Client ID** and **Client Secret**.

## 2. Save the app and authorize

1. In the Dashboard's Platforms page, paste the Client ID/Secret into the
   **Streamer OAuth app** form and save.
2. Click **Authorize** under "Streamer" and log in as your channel.
3. Optional bot account: like YouTube (and unlike Twitch), Kick's streamer
   and bot rows are independent — fill in a separate **Bot OAuth app**
   form (same Kick Developer app or a separate one) and authorize
   separately if you want chat messages to come from a distinct bot login.

Both roles authorize via PKCE (`code_challenge_method=S256`) against
`https://id.kick.com/oauth/authorize`.

## Scopes

The connector requests (unverified — confirm against what Kick's
authorize screen actually shows you):

```
user:read
channel:read
channel:write
chat:write
events:subscribe
```

`channel:write` is what lets Croft change the stream title.

## What the connector does

`packages/kick` (see [Architecture](../develop/architecture.md) for how this fits the
rest of the stack):

- Subscribes to its list of events with Kick
  (`POST /public/v1/events/subscriptions`) when it starts and whenever the
  streamer/bot account changes. The call carries no address: Kick delivers
  to the webhook URL set on the app.
- Verifies inbound webhook deliveries with **asymmetric RSA-SHA256**, not
  an HMAC shared secret — Kick publishes a public key
  (`GET /public/v1/public-key`) that the connector fetches and caches;
  the signed string is `<messageId>.<timestamp>.<rawBody>`. This is a
  deliberate departure from the old integration-era design (a pasted
  webhook secret) — there's no `KICK_WEBHOOK_SECRET` to configure.
  Deliveries are deduped in Redis for 24h by message id (falls back to a
  hash of the raw body if no id is present) so a Kick retry doesn't
  double-fire an event.
- Normalizes webhook payloads into `StreamEvent`s:

  | Kick event | `StreamEvent.type` | Notes |
  |---|---|---|
  | `chat.message.sent` | `chat.message` or `chat.command` | `chat.command` if the text starts with `!` |
  | `channel.followed` | `follow` | |
  | `channel.subscription.new` / `.renewal` | `subscribe` or `subscribe.milestone` | milestone if `months > 1` |
  | `channel.subscription.gifts` | `subscribe.gift` | `data.count` = number of giftees |
  | `moderation.banned` | `ban` or `timeout` | timeout if the ban has an expiry |
  | `livestream.status.updated` | `stream.online` or `stream.offline` | |

- Handles two outbound command types: `chat.send` (→
  `POST /public/v1/chat`, as the bot if there is one) and
  `stream.update_info` (→ `PATCH /public/v1/channels`, title only, always as
  the streamer). The connector has no moderation actions
  (ban/timeout/delete), so `mod.*` action steps do nothing on Kick.
- Refreshes an access token reactively — on a `401` from Kick's API, it
  exchanges the refresh token once and retries, rather than tracking
  expiry proactively. Same pattern as the other connectors.

## REST surface

Unlike `twitch`'s `/rewards` or similar, `kick` (default port 4009) has no
admin API — see [REST API Reference](../develop/rest-api.md) for its `/health`,
`/ready`, and `/webhook` routes.

## Troubleshooting

- **No env vars to set.** Like YouTube, Kick credentials are never
  `.env`/Helm values — they live encrypted in `platform_accounts`, entered
  through the Dashboard. If Kick isn't working, check the Platforms page
  first, not your `.env`.
- **Redirect URI mismatch**: `DASHBOARD_PUBLIC_URL` must be set to your
  real dashboard origin before you register the app.
- **Events not arriving**: since the signature scheme and header names
  here are unverified, a signature-verification failure is the most likely
  first failure mode against a real account. The service answers such a
  delivery with `401 invalid signature`, so look at your reverse proxy's
  access log: a 401 means the webhook reaches you, no request at all means
  the webhook URL is wrong. Errors with Kick's public key are in
  `docker compose logs -f kick`.
- **Title change refused**: reconnect Kick on the Platforms page to grant
  `channel:write`.
- **Moderation actions doing nothing on Kick**: expected — see "What the
  connector does" above, not a bug to chase.
