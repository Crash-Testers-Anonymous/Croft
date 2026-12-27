# Integrations

Third-party services and generic connectors, managed on the dashboard's
**Integrations** page (`/integrations`). Add one by name (autocompletes
against the built-in list below), fill in its config as JSON, and toggle it
on. Each integration is independent — disabling one doesn't touch the
others.

Every integration runs inside the `integrations` service
(`packages/integrations`) and publishes normalized `StreamEvent`s the same
way a platform connector does — see [Architecture](Architecture).

## Built-in integrations

| Name | Config fields | Setup |
|---|---|---|
| `discord` | `webhooks[]`, `channels[]`, `botToken`, `commandPrefix` | Webhook URLs for outbound posts (create one per channel via Discord's channel settings → Integrations → Webhooks); `botToken` enables a two-way bot that reads Discord messages back in **and** lets `discord.send` post/reply as the bot itself (required for actual replies — a webhook is a separate, decoupled identity); `channels[]` maps a purpose name (e.g. `clips`, `live-notifications`) to a channel ID for purpose-based bot sends, an alternative to naming a webhook |
| `obs` | `url`, `password` | OBS's built-in WebSocket server (OBS 28+, Tools → WebSocket Server Settings) — copy the server address/port into `url` (e.g. `ws://localhost:4455`) and the password if you set one. **Docker Compose**: OBS runs on your host, not in a container — use `ws://host.docker.internal:4455`, not `ws://localhost:4455` (the Dashboard's config form hints this); the compose file adds the required `extra_hosts` entry for you |
| `liveprofessor` | `host`, `port` | Audioström LiveProfessor (audio mixing software) OSC control — outbound only, no inbound feedback. LiveProfessor has no fixed OSC port: in LiveProfessor, go to Options → Hardware Controllers → add new → OSC, and set its Input Port to match `port` here. Supports global snapshot/view-set/cue recall and bypass/enable on whichever plugin is currently selected in the LiveProfessor UI. ⚠️ Command addresses are sourced from LiveProfessor's published docs and the Bitfocus Companion module, not independently verified against real hardware by this repo |
| `x32` | `mixers[]` (`{name, host, port?}`, port defaults `10023`) | Behringer/Midas X32 (and M32) console OSC control — outbound only, up to two consoles addressed by `mixer` name in the command payload. No auth/handshake needed — X32's OSC is always on at UDP 10023. Supports channel/main mute and fader, and scene/cue/snippet recall. ⚠️ Per-effect (FX-rack) OSC addressing is deliberately not implemented — the addresses have enough documented variation across sources that the repo's author didn't want to risk a silent no-op on a real console; use scene recall instead until someone confirms the exact FX-slot paths against live hardware |
| `vtubestudio` | `url`, `authToken` | Enable the API plugin in VTube Studio's settings; the first connection attempt prompts for the auth token inside VTS itself — approve it there, then paste the token here |
| `osc` | `listenPort`, `listenAddress`, `targets[]` | Defaults to loopback-only (`127.0.0.1`) on purpose — OSC over UDP has no built-in auth. Widen `listenAddress` **and** the Compose/Helm port binding together if you need LAN access, never just one |
| `midi` | `inputPortName` | Reads a local MIDI input device by name — only meaningful when the `integrations` container has real device access (device passthrough), not a typical cloud/k8s deployment |
| `kofi` | `verificationToken` | Ko-fi → Settings → API → copy the verification token; webhook URL is `<integrations origin>/integrations/kofi/webhook` |
| `patreon` | `webhookSecret` | Patreon's creator webhook settings; same URL pattern: `/integrations/patreon/webhook` |
| `streamelements` | `secret` | StreamElements' webhook signing secret: `/integrations/streamelements/webhook` |
| `throne` | `secret` | `/integrations/throne/webhook` |
| `pulsoid` | `accessToken` | Heart-rate overlay data — generate an access token from your Pulsoid account settings |
| `donordrive` | `domain`, `participantId` | No secret needed, campaign donation data is public. Powers **Extra Life**, **St Jude PLAY Live**, and any other DonorDrive-hosted charity platform — find `domain`/`participantId` on your own org's Fundraising Page URL |
| `crowdcontrol` | `ccUID` | Crowd Control's public PubSub WebSocket (read-only) — find your Crowd Control User ID via the desktop app or your Interact Link |
| `tits` | `url`, `authToken` (if required) | T.I.T.S.'s local WebSocket — ⚠️ **best-effort/unverified**, its API is community-documented, not officially published; confirm the wire protocol against a real running instance before relying on it |
| `voicemod` | `url` | Voicemod's local WebSocket, command-dispatch only (no inbound events) — ⚠️ exact action/method names weren't captured from a live instance, verify before relying on it |
| `paypal` | `webhookId`, `clientId`, `clientSecret` | PayPal's IPN/webhook signature verification via their REST API — see `packages/integrations/src/integrations/paypal.ts` |
| `rcon` | `servers` (`name`, `host`, `port`, `password` each) | Game servers other than Minecraft with a Source RCON console, for game effects and the `rcon.command` step |
| `minecraft` | `host`, `port` (default `25575`), `password` | RCON command dispatch — enable RCON in your server's `server.properties` (`enable-rcon=true`, set `rcon.password`), then wire any Action step to `minecraft.command` with a raw server command (`whitelist add PlayerName`, `say ...`, `kick ...`) |

> **Kick is not in this list.** It used to be a webhook-only integration
> here; it's now a full platform connector (`packages/kick`, alongside
> Twitch/YouTube/TikTok) with its own OAuth connect flow on the Dashboard's
> Platforms page — see [Connecting Kick](Connecting-Kick). If you're looking
> for Kick chat/follow/sub events or `chat.send`, that's where they live
> now, not here.

All webhook receivers verify a signature/token from their config rather
than requiring the shared `SERVICE_TOKEN` — see
[REST API Reference](REST-API-Reference) for the exact auth carve-out.

**Config changes apply live, no restart needed.** The `integrations`
service polls its DB config table every ~15s and, on a diff, cycles the
affected integration's `disable()` → `enable()` in place — so toggling one
on/off or editing its config from the Dashboard takes effect within about
15 seconds, not on the next deploy. If an integration's connection status
looks stuck after an edit, give it that window before assuming something's
wrong; see [Operational Runbooks](Operational-Runbooks) if it's still
showing the old state after that.

The Dashboard's Integrations page also shows a **connection error hint**
per integration when it's enabled but not connected (e.g. OBS refusing the
connection) — the actual underlying error message, not just a generic
"disconnected," pulled from the integration's own `lastError()`.

## Generic connectors

For anything not in the built-in list, two generic connectors cover most
webhook/push-based third-party services without writing new code:

- **Generic WebSocket client** — name + `wss://` URL. Connects out to any
  service that pushes JSON events over a websocket, and republishes them as
  `websocket.client.message` `StreamEvent`s (the streamer-configured
  "logical" event type lives in `data.eventType`/`data.instanceName` since
  this covers an open set of services).
- **Generic HTTP poll** — name, URL, and a JSONPath expression (e.g.
  `$.items`) to extract the events to watch for from a polled endpoint.
  Publishes `http.poll.change` events on change.

Both are added and configured from the Integrations page the same way as
the built-ins.

## Writing a new integration

If a service isn't covered by the built-ins or the two generic connectors,
the `Integration` plugin interface is the extension point — see
[Plugins and SDK](Plugins-and-SDK). Every built-in integration in
`packages/integrations/src/integrations/*.ts` is a working example of the
same interface.

Two ways to run one: drop it in `integrations`' own `user-integrations/`
volume (a dedicated mount, separate from `core`'s `plugins/` volume — see
[Plugins and SDK](Plugins-and-SDK)) as a checksummed `type: "integration"`
manifest (no repo changes, survives upgrades — the `integrations` service
loads it alongside the built-ins at startup), or vendor it in as a
first-party built-in if you're contributing it back upstream. See
[Example: Custom Integration](Example-Custom-Integration) for both, worked
end to end.
