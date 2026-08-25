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
   exact value:

   ```
   <your dashboard origin>/api/platforms/youtube/connect/callback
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
   in the **Bot OAuth client** form (including a bot channel name) and
   authorize separately.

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
- Normalizes chat messages, superchats, and membership events into
  `StreamEvent`s — each carries `liveChatId`/`broadcastId` in `data` when
  the poller has that context, so a reply/action can be routed back to the
  specific broadcast that triggered it. `chat.send` targets the broadcast
  the triggering event came from (or fans out to every active chat if
  none is given); `mod.ban`/`mod.timeout` apply to all active chats.
- **Multi-broadcast & Shorts, Dashboard side**: the Settings page has a
  "YouTube Multi-Broadcast & Shorts" section listing every currently
  live broadcast, letting you designate one as the "Shorts" broadcast.
  This is a title-annotation convenience only — it appends `" [Shorts]"`
  to that specific broadcast's title on `!title`/`stream.update_info`,
  nothing else. It does not tag chat events or overlay data with a Shorts
  flag; there's no `isShorts` field on `StreamEvent`.
- Tracks and rate-limits against your quota — see
  `packages/youtube/src/quota.ts` / `rate-limiter.ts`. If you're hitting
  limits, that's your signal to move the bot account to a separate Google
  Cloud project rather than sharing the streamer's.
- Manages bans via `packages/youtube/src/ban-manager.ts` in response to
  outbound moderation commands.

## Troubleshooting

- **Quota errors**: each Google Cloud project has its own daily quota
  independent of every other install and every other role on the same
  install — move the bot to its own project if the streamer account is
  hitting limits from normal chat polling.
- **Redirect URI mismatch**: same as Twitch — `DASHBOARD_PUBLIC_URL` must be
  set to your real origin before you register the client.
- Logs: `docker compose logs -f youtube`.
