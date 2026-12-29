# Connecting YouTube

YouTube's Data API v3 has a shared daily quota **per OAuth client** — this
is exactly why tools that ship one shared client have unreliable YouTube
support. Each install (and optionally each bot account) uses its own Google
Cloud project, so you're never competing for quota with every other user of
the same tool.

## 1. Create a Google Cloud OAuth client

1. In [Google Cloud Console](https://console.cloud.google.com/), create a
   project (or reuse one).
2. **APIs & Services → Library**: enable **YouTube Data API v3**.
3. **APIs & Services → Credentials → Create Credentials → OAuth client ID**,
   application type **Web application**.
4. **Authorized redirect URIs**: the dashboard's Platforms page shows the
   two exact values. Add both: the first connects accounts, the second is
   for the "YouTube" button on the login page:

   ```
   <your dashboard origin>/api/platforms/youtube/connect/callback
   <your dashboard origin>/api/auth/youtube/callback
   ```

5. If the OAuth consent screen is in "Testing" mode, add the Google account
   you'll authorize as a test user (or publish the app).
6. Copy the **Client ID** and **Client secret**.

## 2. Save and authorize

1. In the dashboard's Platforms page, paste the credentials into the
   **Streamer OAuth client** form and save, then click **Authorize** under
   "Streamer".
2. Optional bot account: unlike Twitch, YouTube's streamer and bot rows are
   fully independent — the bot can use the *same* Google Cloud project or a
   completely separate one (recommended, since it gets its own quota). Fill
   in the **Bot OAuth client** form (the bot channel name is optional) and
   authorize separately. Its project needs the first redirect URI too.

You need the owner or editor role for this. The connector picks up a newly
connected account within 30 seconds, no restart needed. The switch on each
account card pauses the account without disconnecting it.

## Scopes

```
https://www.googleapis.com/auth/youtube
https://www.googleapis.com/auth/youtube.force-ssl
openid
email
```

Covers Live Chat read/moderate, membership/superchat events, and identity.

## What the connector does

`packages/youtube`:

- Polls the **Live Chat API** for every currently-active broadcast on the
  channel (up to 10 at once — YouTube has no chat push/websocket API,
  unlike Twitch) — see `packages/youtube/src/poller.ts`. One channel can
  have more than one simultaneous live broadcast (e.g. a main stream plus
  a Shorts-format re-stream); the poller tracks each independently with
  its own paging cursor, and `stream.online`/`stream.offline` fire off the
  transition to/from zero active broadcasts, not per-broadcast.
- Normalizes chat messages, superchats and super stickers, membership events
  (new, milestone, gifted), deleted messages and bans into `StreamEvent`s — each carries `liveChatId`/`broadcastId` in `data` when
  the poller has that context, so a reply/action can be routed back to the
  specific broadcast that triggered it. `chat.send` targets the broadcast
  the triggering event came from (or fans out to every active chat if
  none is given); `mod.ban`/`mod.timeout` apply to all active chats.
  YouTube reports no follows.
- **Multi-broadcast & Shorts**: the vertical broadcast is recognised by the
  vertical stream key saved on the Stream page (or picked by hand on the
  Settings page) and gets its own title, or the main title with your prefix
  and suffix — see "One title for every platform" in `docs/install/setup-guide.md`. It does
  not tag chat events or overlay data with a Shorts flag; there's no
  `isShorts` field on `StreamEvent`.
- Polls every 5 seconds by default (`YOUTUBE_POLL_INTERVAL_MS`), slower when
  YouTube asks for it, and backs off up to 60 seconds
  (`YOUTUBE_POLL_INTERVAL_MAX_MS`) on quota errors — see
  `packages/youtube/src/quota.ts`. It does not count the quota you used.
- Sends chat messages through a queue, about one every 2.5 seconds
  (`packages/youtube/src/rate-limiter.ts`), from the bot account if there is
  one.
- YouTube has no timeout, so `mod.timeout` is a ban that
  `packages/youtube/src/ban-manager.ts` lifts when the time is up, also after
  a restart. Bans, unbans and message deletions run as the streamer.

## Troubleshooting

- **Quota errors**: each Google Cloud project has its own daily quota
  independent of every other install. Chat polling always uses the streamer's
  project, so raise `YOUTUBE_POLL_INTERVAL_MS` or ask Google for more quota
  there. A bot account in its own project takes only the sent messages off
  the streamer's quota.
- **Redirect URI mismatch**: same as Twitch — `DASHBOARD_PUBLIC_URL` must be
  set to your real origin before you register the client. If only the login
  page's YouTube button fails, the second URI is not registered.
- **Re-authorizing the same account**: the connector keeps its running
  session and the old token. Restart it afterwards with
  `docker compose restart youtube`.
- Logs: `docker compose logs -f youtube`.
