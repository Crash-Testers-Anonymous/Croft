/**
 * Per-integration-type field schema driving the Integrations page's cards — one card per known
 * type (matches packages/integrations/src/integrations/index.ts's MODULES exactly; an
 * integration with any other name has no registered handler and does nothing, per
 * packages/integrations/src/registry.ts's stubInstance fallback), each with real typed fields
 * instead of a raw JSON config textarea.
 *
 * `secret: true` fields are encrypted at rest via @streamtool/shared's encryptSecret — this
 * dashboard already depends on that package (used for platform OAuth tokens), so it's applied
 * directly here rather than importing @streamtool/integrations, which would pull its `midi`
 * native-addon dependency into the dashboard's build for no benefit (dashboard already writes to
 * the `integrations` table directly via Drizzle, not through that service's HTTP API). Field
 * names/secret-ness are kept in exact sync with each module's own `secretFields` declaration —
 * check packages/integrations/src/integrations/<name>.ts if this ever drifts.
 */

export type FieldType = 'text' | 'password' | 'number' | 'json' | 'checkbox';

export interface IntegrationField {
  key: string;
  label: string;
  type: FieldType;
  placeholder?: string;
  /** Encrypted at rest. Never pre-filled from the existing saved value (matches this dashboard's
   * existing convention on the Platforms page's OAuth client secret fields) — left blank on save
   * means "keep the existing encrypted value", not "clear it". */
  secret?: boolean;
  /** For `type: 'json'` fields whose value is an array of objects where one of the object's own
   * fields is itself secret (Discord's `webhooks[].url`, OBS/VTS have no array secrets today) —
   * the array as a whole isn't marked `secret`, this one nested field within each item is. */
  secretArrayField?: string;
}

export interface IntegrationTypeSchema {
  name: string;
  label: string;
  hint?: string;
  /** Where to go to generate this integration's token/secret/webhook — shown as a link on the
   * card. Omitted for integrations with no external credential to fetch (OSC, MIDI). */
  helpUrl?: string;
  helpLabel?: string;
  fields: IntegrationField[];
}

export const INTEGRATION_TYPES: IntegrationTypeSchema[] = [
  {
    name: 'streamelements',
    label: 'StreamElements',
    hint: 'Tips/donations only — follows, subs, and cheers already come from the platform APIs directly.',
    helpUrl: 'https://streamelements.com/dashboard/account/channels',
    helpLabel: 'Get your JWT token (Show secrets)',
    fields: [{ key: 'jwt', label: 'JWT Token', type: 'password', secret: true }],
  },
  {
    name: 'pulsoid',
    label: 'Pulsoid',
    hint: 'Live heart-rate overlay data.',
    helpUrl: 'https://pulsoid.net/ui/keys',
    helpLabel: 'Get your access token',
    fields: [{ key: 'accessToken', label: 'Access Token', type: 'password', secret: true }],
  },
  {
    name: 'crowdcontrol',
    label: 'Crowd Control',
    hint: 'Read-only — reports viewer effect purchases as events. Find your Crowd Control User ID (ccUID) via the desktop app or your Interact Link (the same ID you already share with viewers, not a secret).',
    helpUrl: 'https://developer.crowdcontrol.live/sockets/index.html',
    helpLabel: 'Crowd Control PubSub docs',
    fields: [
      {
        key: 'ccUID',
        label: 'Crowd Control User ID (ccUID)',
        type: 'text',
        placeholder: 'ccuid-01gyb4k468pg3zn56ve3hx3qbg',
      },
    ],
  },
  {
    name: 'kofi',
    label: 'Ko-fi',
    helpUrl: 'https://ko-fi.com/manage/webhooks',
    helpLabel: 'Get your verification token',
    fields: [
      { key: 'verificationToken', label: 'Verification Token', type: 'password', secret: true },
    ],
  },
  {
    name: 'patreon',
    label: 'Patreon',
    helpUrl: 'https://www.patreon.com/portal',
    helpLabel: 'Get your webhook secret',
    fields: [{ key: 'webhookSecret', label: 'Webhook Secret', type: 'password', secret: true }],
  },
  {
    name: 'paypal',
    label: 'PayPal',
    hint: "No secret to paste — verified by round-tripping each payload through PayPal itself. Set the IPN URL in PayPal to the address shown in docs/install/setup-guide.md's Integrations section, then enable this card.",
    helpUrl: 'https://www.paypal.com/businessmanage/preferences/notifications',
    helpLabel: 'Turn on Instant Payment Notifications (IPN)',
    fields: [
      {
        key: 'anonymous',
        label: 'Show donors as Anonymous (otherwise first name only)',
        type: 'checkbox',
      },
      { key: 'sandbox', label: 'Sandbox mode (testing only)', type: 'checkbox' },
    ],
  },
  {
    name: 'throne',
    label: 'Throne',
    helpUrl: 'https://throne.com/settings',
    helpLabel: 'Get your webhook secret',
    fields: [{ key: 'secret', label: 'Webhook Secret', type: 'password', secret: true }],
  },
  {
    name: 'obs',
    label: 'OBS',
    // nosemgrep: javascript.lang.security.detect-insecure-websocket.detect-insecure-websocket -- documents a LAN-only ws:// endpoint (OBS/T.I.T.S./core run without TLS on the local network)
    hint: 'OBS WebSocket (v5) — Tools → WebSocket Server Settings in OBS. Running this stack via Docker Compose? The integrations container can’t reach "localhost" (that means the container itself) — use ws://host.docker.internal:4455 instead.',
    helpUrl: 'https://github.com/obsproject/obs-websocket',
    helpLabel: 'OBS WebSocket docs',
    fields: [
      { key: 'url', label: 'WebSocket URL', type: 'text', placeholder: 'ws://localhost:4455' },
      { key: 'password', label: 'Password', type: 'password', secret: true },
    ],
  },
  {
    name: 'vtubestudio',
    label: 'VTube Studio',
    // nosemgrep: javascript.lang.security.detect-insecure-websocket.detect-insecure-websocket -- documents a LAN-only ws:// endpoint (OBS/T.I.T.S./core run without TLS on the local network)
    hint: 'Auth token is generated by approving a popup inside VTube Studio the first time it connects — leave blank and reconnect to get the popup. Running via Docker Compose? Use ws://host.docker.internal:8001 instead of localhost.',
    helpUrl: 'https://github.com/DenchiSoft/VTubeStudio',
    helpLabel: 'VTube Studio API docs',
    fields: [
      { key: 'url', label: 'WebSocket URL', type: 'text', placeholder: 'ws://localhost:8001' },
      {
        key: 'authToken',
        label: 'Auth Token',
        type: 'password',
        secret: true,
      },
    ],
  },
  {
    name: 'tits',
    label: 'T.I.T.S.',
    // nosemgrep: javascript.lang.security.detect-insecure-websocket.detect-insecure-websocket -- documents a LAN-only ws:// endpoint (OBS/T.I.T.S./core run without TLS on the local network)
    hint: "Tipping Interactive Text-to-Speech — local WebSocket API. Port/protocol are community-documented, not officially published; verify against your own running instance if it doesn't connect. Running via Docker Compose? Use ws://host.docker.internal:24051 instead of localhost.",
    helpUrl: 'https://ko-fi.com/anlan',
    helpLabel: 'T.I.T.S. (community info)',
    fields: [
      { key: 'url', label: 'WebSocket URL', type: 'text', placeholder: 'ws://localhost:24051' },
    ],
  },
  {
    name: 'voicemod',
    label: 'Voicemod',
    // nosemgrep: javascript.lang.security.detect-insecure-websocket.detect-insecure-websocket -- documents a LAN-only ws:// endpoint (OBS/T.I.T.S./core run without TLS on the local network)
    hint: 'Get your Client Key from Voicemod → Settings → Voicemod SDK / Websocket API. Running via Docker Compose? Use ws://host.docker.internal:59129/v1 instead of localhost.',
    helpUrl: 'https://control.voicemod.net/',
    helpLabel: 'Voicemod app settings',
    fields: [
      { key: 'url', label: 'WebSocket URL', type: 'text', placeholder: 'ws://localhost:59129/v1' },
      { key: 'clientKey', label: 'Client Key', type: 'password', secret: true },
    ],
  },
  {
    name: 'soundboard',
    label: 'Soundboard',
    hint: 'The Soundboard app on a PC, for sounds with an audio output of their own. In the app, press "Copy connection address" and paste it here. If the name of the computer in it is not found, put its IP address there.',
    fields: [
      {
        key: 'address',
        label: 'Connection address',
        type: 'password',
        secret: true,
        placeholder: 'ws://computer:7575/?token=...',
      },
    ],
  },
  {
    name: 'minecraft',
    label: 'Minecraft (RCON)',
    hint: 'Run server commands from stream events — e.g. whitelist a channel-point redeemer, or announce a raid in-game. Requires enable-rcon=true and an rcon.password set in your server.properties.',
    helpUrl: 'https://minecraft.wiki/w/Server.properties',
    helpLabel: 'Minecraft server.properties (RCON settings)',
    fields: [
      { key: 'host', label: 'Host', type: 'text', placeholder: '127.0.0.1' },
      { key: 'port', label: 'Port', type: 'number', placeholder: '25575' },
      { key: 'password', label: 'RCON Password', type: 'password', secret: true },
    ],
  },
  {
    name: 'rcon',
    label: 'Game server (RCON)',
    hint: 'Game servers other than Minecraft that have a Source RCON console, for Game Effects and the rcon.command step. Not for online games with anti-cheat.',
    fields: [
      {
        key: 'servers',
        label: 'Servers',
        type: 'json',
        placeholder: '[{"name":"factorio","host":"192.168.1.60","port":27015,"password":"..."}]',
        secretArrayField: 'password',
      },
    ],
  },
  {
    name: 'osc',
    label: 'OSC',
    hint: 'Bidirectional UDP. Listen address defaults to loopback — widening it accepts unauthenticated OSC from anyone on the network.',
    fields: [
      {
        key: 'listenPort',
        label: 'Listen Port',
        type: 'number',
        placeholder: '9000',
      },
      {
        key: 'listenAddress',
        label: 'Listen Address',
        type: 'text',
        placeholder: '127.0.0.1',
      },
      {
        key: 'targets',
        label: 'Outbound Targets',
        type: 'json',
        placeholder: '[{"label":"resolume","host":"127.0.0.1","port":7000}]',
      },
    ],
  },
  {
    name: 'liveprofessor',
    label: 'LiveProfessor',
    hint: 'Outbound OSC control (global snapshot/view set/cue recall, selected-plugin bypass). Add an OSC controller in LiveProfessor itself (Options → Hardware Controllers → add new → OSC) and set its "Input Port" to match the port below — LiveProfessor has no fixed default port, this has to be paired manually.',
    helpUrl: 'https://intercom.help/audiostrom/en/articles/8318618-global-osc-commands',
    helpLabel: 'LiveProfessor OSC command reference',
    fields: [
      { key: 'host', label: 'Host', type: 'text', placeholder: '127.0.0.1' },
      { key: 'port', label: "Port (LiveProfessor's configured Input Port)", type: 'number' },
    ],
  },
  {
    name: 'x32',
    label: 'X32 / M32',
    hint: "Outbound OSC control (channel/main mute/fader, scene/cue/snippet recall) for up to two consoles at once — e.g. a front-of-house desk and a separate stream-mix desk. Port defaults to 10023, the X32/M32's fixed OSC port, if left blank per mixer.",
    fields: [
      {
        key: 'mixers',
        label: 'Mixers',
        type: 'json',
        placeholder:
          '[{"name":"fob","host":"192.168.1.50","port":10023},{"name":"stream","host":"192.168.1.51","port":10023}]',
      },
    ],
  },
  {
    name: 'midi',
    label: 'MIDI',
    fields: [{ key: 'inputPortName', label: 'Input Port Name', type: 'text' }],
  },
  {
    name: 'discord',
    label: 'Discord',
    hint: 'The chat mirror copies chat, subs, tips, raids and mod actions into one channel for your mods. Twitch: all of these. YouTube: no raids. TikTok: chat and gifts only. Kick: chat, subs, gifted subs and bans.',
    helpUrl: 'https://discord.com/developers/applications',
    helpLabel: 'Get a bot token / create webhooks in your server’s channel settings',
    fields: [
      { key: 'commandPrefix', label: 'Command Prefix', type: 'text', placeholder: '!' },
      {
        key: 'botToken',
        label:
          'Bot Token (optional — for inbound commands, or bot-authenticated replies via channels below)',
        type: 'password',
        secret: true,
      },
      {
        key: 'webhooks',
        label: 'Webhooks',
        type: 'json',
        placeholder: '[{"name":"alerts","url":"https://discord.com/api/webhooks/..."}]',
        secretArrayField: 'url',
      },
      {
        key: 'channels',
        label: 'Channels (purpose → channel ID, requires a bot token — posts as the bot itself)',
        type: 'json',
        placeholder: '[{"purpose":"clips","channelId":"123456789012345678"}]',
      },
      {
        key: 'mirrorChannelId',
        label: 'Chat mirror: channel ID (bot token needed; blank = off)',
        type: 'text',
        placeholder: '123456789012345678',
      },
      {
        key: 'mirrorWebhook',
        label: 'Chat mirror: or a webhook name from the list above (blank = off)',
        type: 'text',
        placeholder: 'mod-mirror',
      },
    ],
  },
  {
    name: 'bluesky',
    label: 'Bluesky',
    hint: 'One post when you go live, however many platforms you stream to. Use an app password, never your account password. The Bluesky app does not show edits, so "update" replaces the post.',
    helpUrl: 'https://bsky.app/settings/app-passwords',
    helpLabel: 'Create an app password',
    fields: [
      { key: 'identifier', label: 'Handle', type: 'text', placeholder: 'you.bsky.social' },
      { key: 'appPassword', label: 'App password', type: 'password', secret: true },
      {
        key: 'service',
        label: 'Server (only if you host your own)',
        type: 'text',
        placeholder: 'https://bsky.social',
      },
      {
        key: 'template',
        label: 'Go-live post — {title} {game} {link} {platforms}, \\n for a new line',
        type: 'text',
        placeholder: '🔴 Live now: {title}\\nPlaying: {game}\\n{link}',
      },
      {
        key: 'link',
        label: 'Link to post (blank: the first live platform)',
        type: 'text',
        placeholder: 'https://twitch.tv/yourname',
      },
      {
        key: 'delaySeconds',
        label: 'Wait before posting (seconds)',
        type: 'number',
        placeholder: '60',
      },
      { key: 'updateOnEnd', label: 'Update the post when the stream ends', type: 'checkbox' },
      {
        key: 'endTemplate',
        label: 'Text after the stream ends',
        type: 'text',
        placeholder: 'The stream has ended. Thanks for watching: {title}\\n{link}',
      },
      {
        key: 'deleteOnEnd',
        label: 'Delete the post when the stream ends (wins over update)',
        type: 'checkbox',
      },
      {
        key: 'endDelayMinutes',
        label: 'Minutes offline before the stream counts as ended',
        type: 'number',
        placeholder: '10',
      },
    ],
  },
  {
    name: 'mastodon',
    label: 'Mastodon',
    hint: 'One post when you go live, however many platforms you stream to. In your server: Preferences → Development → New application, scope write:statuses, then copy the access token.',
    helpUrl: 'https://docs.joinmastodon.org/client/token/',
    helpLabel: 'About access tokens',
    fields: [
      { key: 'instanceUrl', label: 'Server', type: 'text', placeholder: 'https://mastodon.social' },
      { key: 'accessToken', label: 'Access token', type: 'password', secret: true },
      {
        key: 'visibility',
        label: 'Visibility (public, unlisted, private, direct)',
        type: 'text',
        placeholder: 'public',
      },
      {
        key: 'template',
        label: 'Go-live post — {title} {game} {link} {platforms}, \\n for a new line',
        type: 'text',
        placeholder: '🔴 Live now: {title}\\nPlaying: {game}\\n{link}',
      },
      {
        key: 'link',
        label: 'Link to post (blank: the first live platform)',
        type: 'text',
        placeholder: 'https://twitch.tv/yourname',
      },
      {
        key: 'delaySeconds',
        label: 'Wait before posting (seconds)',
        type: 'number',
        placeholder: '60',
      },
      { key: 'updateOnEnd', label: 'Update the post when the stream ends', type: 'checkbox' },
      {
        key: 'endTemplate',
        label: 'Text after the stream ends',
        type: 'text',
        placeholder: 'The stream has ended. Thanks for watching: {title}\\n{link}',
      },
      {
        key: 'deleteOnEnd',
        label: 'Delete the post when the stream ends (wins over update)',
        type: 'checkbox',
      },
      {
        key: 'endDelayMinutes',
        label: 'Minutes offline before the stream counts as ended',
        type: 'number',
        placeholder: '10',
      },
    ],
  },
];

export function schemaFor(name: string): IntegrationTypeSchema | undefined {
  return INTEGRATION_TYPES.find((t) => t.name === name);
}
