# TTS and SFX

The `tts` service (`packages/tts`) owns a single playback queue for
text-to-speech, sound-effect and song playback — configured on the dashboard's
**TTS / SFX** page.

## Engines

| Engine | Type | Credentials |
|---|---|---|
| `piper` | Local, free, offline | none — runs in-container |
| `elevenlabs` | Cloud | API key via `POST /settings/credentials/elevenlabs` |
| `azure` | Cloud | `apiKey` and `region`, for example `westeurope` |
| `google` | Cloud | API key via `POST /settings/credentials/google` |

Cloud credentials are write-only from the client's perspective — they're
never echoed back on a `GET`, and the API key is saved encrypted. Set a default
engine under **Settings** on the same page; you can give individual viewers a
voice profile override (`platform` + `userId` → `engine` + `voiceId`).

Two limits keep cloud costs down: a daily character budget (default 20,000, `0`
is unlimited) and a cooldown per viewer (default 15 seconds). Text over a limit
is spoken by `piper` instead.

## Triggering playback

- **Chat TTS** reads chat messages aloud. Off by default; switch on **Speak
  chat messages aloud** and set the minimum chat level, the longest message
  (default 200 characters, longer ones are skipped) and blocked words.
- The `tts.speak` action step queues a fixed text (see
  [Action Steps Reference](action-steps.md)). It has no placeholders, so
  it cannot read out the message of a donation or reward.
- The `sfx.play` action step queues a sound from the SFX library by its
  `sfxId`. Upload mp3 or wav files up to 20MB on the dashboard or via
  `POST /sfx` (field `file`, optional `name`); they are kept on the `sfx`
  volume (`sfx-data` in `docker-compose.yml`).
- The `media.play` action step fetches a YouTube URL via `yt-dlp` and
  queues it — this is what `!songrequest` plays through (see
  [Rewards and Loyalty](rewards-and-loyalty.md)). Videos over 10 minutes or 50MB
  are refused.

All of them share one queue. Sound effects go first, then `tts.speak` and
songs, then chat TTS; within a group it is first come, first served. An item
plays for 2 minutes at most, a song for 10. The queue holds 200
waiting items; past that the oldest of the lowest group is dropped — `GET
/queue` for current state, `DELETE /queue/:id` to remove an item, `POST
/queue/skip` to skip whatever's playing.

## Hearing it

Add the `tts-player` overlay (`/overlays/tts-player`, URL on the dashboard's
Overlays page) as a browser source in OBS or in the desktop overlay app. It
plays each queued item and acks it (`POST /queue/ack`), so the queue advances
when playback ends; with no player, it advances 5 s after the item's duration
(or after the limit above).

The words are shown while they are spoken. Switch that off, or move them to the
top, under Overlays → `tts-player` → settings (`showText`, `position`). The test
button there shows a line and plays a short tone.

In an ordinary browser tab, autoplay is blocked until you click the
"Click to enable audio" button.

`media.play` audio is played here too. If you also use the `media-request`
overlay for the video, mute that browser source, or you hear the song twice.

## Live queue state

`tts` publishes queue state on the `streamtool:tts:queue` Redis channel
after every change (see [Architecture](../develop/architecture.md)) — the `overlays` service
subscribes to this to tell the `tts-player` overlay what to play. The
dashboard's TTS / SFX page reads `GET /queue` when it loads.
