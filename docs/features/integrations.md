# Integrations

Third-party services and generic connectors, managed on the dashboard's
**Integrations** page (`/integrations`). Almost every built-in has its own card: fill
in its fields, tick the checkbox and press Save. Lists (`[]` below) are typed
as JSON. A saved secret is never shown again; leaving its field empty keeps
it. Each integration is independent — disabling one doesn't touch the others.

Every integration runs inside the `integrations` service
(`packages/integrations`) and publishes normalized `StreamEvent`s the same
way a platform connector does — see [Architecture](../develop/architecture.md).

## Built-in integrations

| Name | Config fields | Setup |
|---|---|---|
| `discord` | `webhooks[]` (`name`, `url`), `channels[]` (`purpose`, `channelId`), `botToken`, `commandPrefix` (default `!`), `mirrorChannelId` or `mirrorWebhook` | Webhook URLs for outbound posts (create one per channel via Discord's channel settings → Integrations → Webhooks); `botToken` enables a two-way bot that reads Discord messages back in **and** lets `discord.send` post/reply as the bot itself (required for actual replies — a webhook is a separate, decoupled identity); `channels[]` maps a purpose name (e.g. `clips`, `live-notifications`) to a channel ID for purpose-based bot sends, an alternative to naming a webhook. The mirror fields copy chat into one channel for your mods, off while both are empty |
| `obs` | `url`, `password` | OBS's built-in WebSocket server (OBS 28+, Tools → WebSocket Server Settings) — copy the server address/port into `url` (e.g. `ws://localhost:4455`) and the password if you set one. **Docker Compose**: OBS runs on your host, not in a container — use `ws://host.docker.internal:4455`, not `ws://localhost:4455` (the Dashboard's config form hints this); the compose file adds the required `extra_hosts` entry for you |
| `liveprofessor` | `host`, `port` | Audioström LiveProfessor (audio mixing software) OSC control — outbound only, no inbound feedback. LiveProfessor has no fixed OSC port: in LiveProfessor, go to Options → Hardware Controllers → add new → OSC, and set its Input Port to match `port` here. Supports global snapshot/view-set/cue recall and bypass/enable on whichever plugin is currently selected in the LiveProfessor UI. ⚠️ Command addresses are sourced from LiveProfessor's published docs and the Bitfocus Companion module, not independently verified against real hardware by this repo |
| `x32` | `mixers[]` (`{name, host, port?}`, port defaults `10023`) | Behringer/Midas X32 (and M32) console OSC control — outbound only, up to two consoles addressed by `mixer` name in the command payload. No auth/handshake needed — X32's OSC is always on at UDP 10023. Supports channel/main mute and fader, and scene/cue/snippet recall. ⚠️ Per-effect (FX-rack) OSC addressing is deliberately not implemented — the addresses have enough documented variation across sources that the repo's author didn't want to risk a silent no-op on a real console; use scene recall instead until someone confirms the exact FX-slot paths against live hardware |
| `vtubestudio` | `url`, `authToken` | Enable the API plugin in VTube Studio's settings and leave `authToken` empty; the first connection shows a prompt inside VTS itself — approve it there and the token is saved for you. `url` defaults to `ws://localhost:8001` |
| `osc` | `listenPort`, `listenAddress`, `targets[]` (`label`, `host`, `port`) | `osc.send` needs a `listenPort` too. Defaults to loopback-only (`127.0.0.1`) on purpose — OSC over UDP has no built-in auth. Widen `listenAddress` **and** the Compose/Helm port binding together if you need LAN access, never just one |
| `midi` | `inputPortName` | Reads a local MIDI input device by name — only meaningful when the `integrations` container has real device access (device passthrough), not a typical cloud/k8s deployment |
| `kofi` | `verificationToken` | Ko-fi → Settings → API → copy the verification token; webhook URL is `<integrations origin>/integrations/kofi/webhook` |
| `patreon` | `webhookSecret` | Patreon's creator webhook settings; same URL pattern: `/integrations/patreon/webhook` |
| `streamelements` | `jwt` | Tips only. The JWT token from your StreamElements account (Channels → Show secrets). It connects out to StreamElements, so there is no webhook URL to set |
| `throne` | `secret` | Webhook URL `/integrations/throne/webhook`; the secret has to arrive in the `x-throne-secret` header |
| `pulsoid` | `accessToken` | Heart-rate overlay data — generate an access token from your Pulsoid account settings |
| `donordrive` | `name`, `domain`, `participantId`, interval (at least 15 seconds) | Not a card but its own list, **DonorDrive fundraisers**, with as many as you run. No secret needed, campaign donation data is public. Powers **Extra Life**, **St Jude PLAY Live**, and any other DonorDrive-hosted charity platform — find `domain`/`participantId` on your own org's Fundraising Page URL |
| `crowdcontrol` | `ccUID` | Crowd Control's public PubSub WebSocket (read-only) — find your Crowd Control User ID via the desktop app or your Interact Link |
| `tits` | `url` (default `ws://localhost:24051`) | T.I.T.S.'s local WebSocket — ⚠️ **best-effort/unverified**, its API is community-documented, not officially published; confirm the wire protocol against a real running instance before relying on it |
| `voicemod` | `url` (default `ws://localhost:59129/v1`), `clientKey` | The client key is required. Voicemod's local WebSocket, command-dispatch only (no inbound events) — ⚠️ exact action/method names weren't captured from a live instance, verify before relying on it |
| `paypal` | `anonymous`, `sandbox` (both checkboxes) | Set PayPal's IPN (Instant Payment Notification) URL to `/integrations/paypal/webhook`. No secret: every notification is sent back to PayPal to check it. Donors are shown by first name, or as Anonymous |
| `rcon` | `servers` (`name`, `host`, `port`, `password` each) | Game servers other than Minecraft with a Source RCON console, for game effects and the `rcon.command` step |
| `soundboard` | `address` | The Soundboard app on a PC: sounds with an audio output of their own. Paste what its **Copy connection address** gives. Steps: `soundboard.play`, `soundboard.stop`, `soundboard.mute` |
| `minecraft` | `host`, `port` (default `25575`), `password` | RCON command dispatch — enable RCON in your server's `server.properties` (`enable-rcon=true`, set `rcon.password`), then wire any Action step to `minecraft.command` with a raw server command (`whitelist add PlayerName`, `say ...`, `kick ...`) |
| `bluesky` | `identifier`, `appPassword`, `service`, plus the go-live fields | One post when you go live, and the `bluesky.post` step. Use an app password, never your account password |
| `mastodon` | `instanceUrl`, `accessToken`, `visibility`, plus the go-live fields | Same, and the `mastodon.post` step. The token needs the scope `write:statuses` |
| `homeassistant` | set on the **Room Lights** page (`/lights`) | Lights that react to events, and the `lights.colour` step |

The go-live fields of `bluesky` and `mastodon` are `template`, `link`,
`delaySeconds`, `updateOnEnd`, `endTemplate`, `deleteOnEnd` and
`endDelayMinutes`.

> **Kick is not in this list.** It used to be a webhook-only integration
> here; it's now a full platform connector (`packages/kick`, alongside
> Twitch/YouTube/TikTok) with its own OAuth connect flow on the Dashboard's
> Platforms page — see [Connecting Kick](../connect/kick.md). If you're looking
> for Kick chat/follow/sub events or `chat.send`, that's where they live
> now, not here.

The webhook receivers (`kofi`, `patreon`, `paypal`, `throne`) check the sender
themselves rather than requiring the shared `SERVICE_TOKEN` — see
[REST API Reference](../develop/rest-api.md) for the exact auth carve-out. With
their card switched off they answer 404 and take nothing in.

**Config changes apply live, no restart needed.** The `integrations`
service polls its DB config table every ~15s and, on a diff, cycles the
affected integration's `disable()` → `enable()` in place — so toggling one
on/off or editing its config from the Dashboard takes effect within about
15 seconds, not on the next deploy. If an integration's connection status
looks stuck after an edit, give it that window before assuming something's
wrong; see [Operational Runbooks](../operate/runbooks.md) if it's still
showing the old state after that.

The Dashboard's Integrations page also shows a **connection error hint**
per integration when it's enabled but not connected (e.g. OBS refusing the
connection) — the actual underlying error message, not just a generic
"disconnected," pulled from the integration's own `lastError()`. Integrations
that don't report one only show "not connected".

## Heart rate without Pulsoid

The [Croft Heart app](https://github.com/Crash-Testers-Anonymous/croft-heart)
reads a Bluetooth heart rate sensor on your computer and sends it to Croft, for
the `heart-rate` overlay. No account is needed.

1. On the Integrations page, under **Heart rate**, choose **Make a connect code**.
2. Paste the code into the app. It holds the address of your Croft and a key that
   can only send a heart rate.
3. Pick your sensor in the app.

A new code replaces the old one. The app posts `{"bpm": 92}` to `/api/heart-rate`
with the header `Authorization: Bearer <key>`, so another program can do the same.

## Generic connectors

For anything not in the built-in list, two generic connectors cover most
push- or poll-based third-party services without writing new code. Both only
connect to public addresses, not to your own network.

- **Generic WebSocket client** (`websocket-client`) — name + `wss://` URL.
  Connects out to any service that pushes JSON events over a websocket, and
  republishes them as `websocket.client.message` `StreamEvent`s (the
  streamer-configured "logical" event type lives in
  `data.eventType`/`data.instanceName` since this covers an open set of
  services). Without a `mapping`, every message arrives as it is, with the
  event type `message`.
- **Generic HTTP poll** (`http-poll`) — name, URL, interval (at least 5
  seconds) and a JSONPath expression (e.g. `$.items`) for the value to watch
  in a polled endpoint. Publishes `http.poll.change` events when that value
  changes.

The Integrations page has a list with an add form for each, with the fields
above. A mapping, a header or a diff strategy can only be set through the
[REST API](../develop/rest-api.md):

```bash
curl -X POST http://localhost:4004/integrations/websocket-client/instances \
  -H "authorization: Bearer $SERVICE_TOKEN" -H 'content-type: application/json' \
  -d '{"name":"race-timer","url":"wss://example.com/socket",
       "mapping":[{"eventType":"lap","when":{"path":"$.type","equals":"lap"},"dataPath":"$.data"}]}'
```

- A mapping rule has an `eventType` and optionally `when`, `dataPath`,
  `sourceUserIdPath` and `sourceUsernamePath`. The first rule whose `when`
  fits is used, else the first one without `when`.
- `websocket-client` also takes `authHeaderName`, `authHeaderValue` and
  `reconnectPolicy` (`initialDelayMs`, `maxDelayMs`).
- `http-poll` takes `name`, `url`, `jsonPath`, `method`, `headers`,
  `pollIntervalMs` and `diffStrategy` (`any-change`, `numeric-increase` or
  `new-array-item`).

An instance that you add, switch or remove is picked up within seconds, without
a restart. The same goes for a DonorDrive fundraiser. Both connectors are on by
themselves; `PUT /integrations/<name>/config` with `{"enabled":false}` switches
one off.

## Writing a new integration

If a service isn't covered by the built-ins or the two generic connectors,
the `IntegrationModule` plugin interface is the extension point — see
[Plugins and SDK](../develop/plugins-and-sdk.md). Every built-in integration in
`packages/integrations/src/integrations/*.ts` is a working example of the
same interface.

Two ways to run one: drop it in `integrations`' own `user-integrations/`
volume (a dedicated mount, separate from `core`'s `plugins/` volume — see
[Plugins and SDK](../develop/plugins-and-sdk.md)) as a checksummed `type: "integration"`
manifest (no repo changes, survives upgrades — the `integrations` service
loads it alongside the built-ins at startup; it gets no card on the
Integrations page, so it is configured through the REST API), or vendor it
in as a first-party built-in if you're contributing it back upstream. See
[Example: Custom Integration](../develop/examples/custom-integration.md) for both, worked
end to end.
