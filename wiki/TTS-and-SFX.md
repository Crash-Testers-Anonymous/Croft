# TTS and SFX

The `tts` service (`packages/tts`) owns a single playback queue for
text-to-speech and sound-effect playback — configured on the dashboard's
**TTS** page.

## Engines

| Engine | Type | Credentials |
|---|---|---|
| `piper` | Local, free, offline | none — runs in-container |
| `elevenlabs` | Cloud | API key via `POST /settings/credentials/elevenlabs` |
| `azure` | Cloud | API key via `POST /settings/credentials/azure` |
| `google` | Cloud | API key via `POST /settings/credentials/google` |

Cloud credentials are write-only from the client's perspective — they're
saved encrypted and never echoed back on a `GET`. Set a default engine on
the Settings sub-page; individual viewers can get a per-user voice profile
override (`platform` + `userId` → `engine` + `voiceId`), so e.g. subscribers
can pick their own TTS voice.

## Triggering playback

- The `tts.speak` action step queues arbitrary text (see
  [Action Steps Reference](Action-Steps-Reference)) — typically wired to a
  chat command or a donation/redeem trigger reading the message text.
- The `sfx.play` action step queues a sound file from the `sfx` volume
  (`sfx-data` in `docker-compose.yml`) — upload/manage files via
  `POST /sfx`.
- The `media.play` action step fetches a YouTube URL via `yt-dlp` and
  queues it — this is what song requests ultimately play through (see
  [Rewards and Loyalty](Rewards-and-Loyalty)).

All three share the same ordered queue — `GET /queue` for current state,
`DELETE /queue/:id` to remove an item, `POST /queue/skip` to skip
whatever's playing.

## Live queue state

`tts` publishes queue state on the `streamtool:tts:queue` Redis channel
after every change (see [Architecture](Architecture)) — the dashboard
subscribes to this for a live "now playing" view without polling.
