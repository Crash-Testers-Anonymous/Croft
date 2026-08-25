# Connecting Kick

> ⚠️ **Unverified against a live Kick account.** Every file in
> `packages/kick` (`auth.ts`, `api.ts`, `webhook-signature.ts`,
> `normalize.ts`) carries an explicit header comment saying so — endpoint
> paths, header names, payload shapes, and scopes here were built from
> Kick's public developer docs, not exercised against a real Kick
> Developer app or a live webhook delivery. Treat this page as "best
> current understanding," not a confirmed-working guide the way
> [Connecting Twitch](Connecting-Twitch)/[Connecting YouTube](Connecting-YouTube)
> are. If something below doesn't match what Kick's dashboard actually
> shows you, the code (`packages/kick/src`) and Kick's own docs win — and
> please report the mismatch.

Kick is a full platform connector (`packages/kick`), not a webhook-only
integration — it used to be listed in [Integrations](Integrations), it
isn't anymore. It follows the same "bring your own OAuth app, no shared
credentials or quota" model as every other platform in this stack.

## 1. Register a Kick Developer app

1. Go to Kick's developer portal and create an application (see Kick's own
   docs for the current URL/flow — this changes more often than Twitch's).
2. **Redirect URI**: the Dashboard's Platforms page shows the exact value
   to paste, derived from `DASHBOARD_PUBLIC_URL`:

   ```
   <your dashboard origin>/api/platforms/kick/connect/callback
   ```

3. Copy the **Client ID** and **Client Secret**.

## 2. Save the app and authorize

1. In the Dashboard's Platforms page, paste the Client ID/Secret into the
   **Streamer OAuth client** form and save.
2. Click **Authorize** under "Streamer" and log in as your channel.
3. Optional bot account: like YouTube (and unlike Twitch), Kick's streamer
   and bot rows are independent — fill in a separate **Bot OAuth client**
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
chat:write
events:subscribe
```

## What the connector does

`packages/kick` (see [Architecture](Architecture) for how this fits the
rest of the stack):

- Registers a single account-level webhook subscription with Kick
  (`POST /public/v1/events/subscriptions`) whenever the streamer/bot
  account changes, pointed at this deployment's `/webhook` endpoint —
  unlike Twitch's EventSub, there's one URL for everything, not a
  subscription per event type.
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

- Handles exactly one outbound command type: `chat.send` (→
  `POST /public/v1/chat`). Kick's public API doesn't currently expose
  moderation actions (ban/timeout/delete), so `mod.*`-targeted commands
  from `core`'s action steps have no effect on Kick — they're silently
  ignored by this connector, not queued or retried.
- Refreshes an access token reactively — on a `401` from Kick's API, it
  exchanges the refresh token once and retries, rather than tracking
  expiry proactively. Same pattern as the other connectors.

## REST surface

Unlike `twitch`'s `/rewards` or similar, `kick` (default port 4009) has no
admin API — see [REST API Reference](REST-API-Reference) for its `/health`,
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
  first failure mode against a real account — check `kick` service logs
  for a rejected-signature message before assuming the webhook itself
  isn't reaching you (`docker compose logs -f kick`).
- **Moderation actions doing nothing on Kick**: expected — see "What the
  connector does" above, not a bug to chase.
