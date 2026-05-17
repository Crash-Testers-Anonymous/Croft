/**
 * Setup instructions surfaced to the Dashboard (currently a placeholder
 * service — see packages/dashboard/README.md) via GET /setup on this
 * service. Rendering it is the Dashboard phase's job; this is the content
 * of record so that phase doesn't have to reverse-engineer it.
 */
export const YOUTUBE_SETUP_DOCS = `# Connect YouTube

This service never ships a shared Google OAuth client — every self-hosted
install uses **your own** Google Cloud project and YouTube Data API v3 OAuth
client. That's the whole reason this project exists instead of Streamer.bot,
whose shared YouTube client means every user draws against the same daily
quota. Here, your quota is yours alone.

## 1. Create a Google Cloud project

1. Go to https://console.cloud.google.com/projectcreate and create a project
   (or reuse an existing one you control).
2. Under **APIs & Services > Library**, enable **YouTube Data API v3**.

## 2. Create an OAuth 2.0 client

1. Under **APIs & Services > OAuth consent screen**, configure an External
   (or Internal, for Workspace accounts) consent screen. Add your own
   Google account as a test user if the app stays in "Testing" mode.
2. Under **APIs & Services > Credentials**, create an **OAuth client ID** of
   type "Web application" (or "Desktop app" if you're completing the
   authorization flow locally).
3. Add your Dashboard's OAuth redirect URI to "Authorized redirect URIs".
4. Copy the generated **Client ID** and **Client Secret**.

## 3. Authorize your streamer (and optionally bot) account

1. In the Dashboard, go to Platform Connections > YouTube and paste in the
   Client ID / Client Secret from step 2.
2. Complete the Google OAuth consent flow with the account you stream
   from (role: streamer). If you use a separate bot/brand account for chat
   messages, repeat with that account (role: bot) — its own Client ID/Secret
   can be the same Google Cloud project's client.
3. The Dashboard requests \`access_type=offline\` so a refresh token is
   issued; both the client secret and every token are encrypted at rest
   (AES-256-GCM) before being stored.

## Known limitation: no native "timeout"

Twitch has a first-class timeout (temporary, resumable mute). YouTube's
Live Chat API does not — the closest primitive is a **ban**. This connector
maps \`mod.timeout\` to a temporary \`liveChatBan\` plus its own scheduled
removal, so from the streamer's perspective it behaves like a timeout
(the user is silently un-banned when the duration elapses, and moderators
can lift it early). It is not silently no-op'd — but be aware the user sees
"banned", not "timed out", in their own YouTube client during that window.

## Rate limits

YouTube doesn't publish a hard chat-send rate limit; empirically it's
roughly one message per 2-3 seconds per account before messages start
getting silently dropped or delayed. Outbound \`chat.send\` is queued
through a token bucket to stay under that.
`;
