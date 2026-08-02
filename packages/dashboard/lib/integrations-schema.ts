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
    helpUrl: 'https://streamelements.com/dashboard/account/channels',
    helpLabel: 'Get your webhook secret',
    fields: [{ key: 'secret', label: 'Webhook Secret', type: 'password', secret: true }],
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
    hint: "No secret to paste — verified by round-tripping each payload through PayPal itself. Set the IPN URL in PayPal to the address shown in docs/SETUP.md's Integrations section, then enable this card.",
    helpUrl: 'https://www.paypal.com/businessmanage/preferences/notifications',
    helpLabel: 'Turn on Instant Payment Notifications (IPN)',
    fields: [{ key: 'sandbox', label: 'Sandbox mode (testing only)', type: 'checkbox' }],
  },
  {
    name: 'throne',
    label: 'Throne',
    helpUrl: 'https://throne.com/settings',
    helpLabel: 'Get your webhook secret',
    fields: [{ key: 'secret', label: 'Webhook Secret', type: 'password', secret: true }],
  },
  {
    name: 'donordrive',
    label: 'DonorDrive (Extra Life, St Jude PLAY Live, etc.)',
    hint: 'Powers Extra Life, St Jude PLAY Live, and any other DonorDrive-hosted charity platform — no secret needed, campaign donation data is public. Find domain and participantId on your Fundraising Page URL.',
    helpUrl: 'https://github.com/DonorDrive/PublicAPI',
    helpLabel: 'DonorDrive Public API docs',
    fields: [
      { key: 'domain', label: 'Domain', type: 'text', placeholder: 'testdrive.donordrive.com' },
      { key: 'participantId', label: 'Participant ID', type: 'text', placeholder: '19265' },
      { key: 'pollIntervalMs', label: 'Poll Interval (ms)', type: 'number', placeholder: '30000' },
    ],
  },
  {
    name: 'obs',
    label: 'OBS',
    hint: 'OBS WebSocket (v5) — Tools → WebSocket Server Settings in OBS.',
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
    hint: 'Auth token is generated by approving a popup inside VTube Studio the first time it connects — leave blank and reconnect to get the popup.',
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
    hint: "Tipping Interactive Text-to-Speech — local WebSocket API. Port/protocol are community-documented, not officially published; verify against your own running instance if it doesn't connect.",
    helpUrl: 'https://ko-fi.com/anlan',
    helpLabel: 'T.I.T.S. (community info)',
    fields: [
      { key: 'url', label: 'WebSocket URL', type: 'text', placeholder: 'ws://localhost:24051' },
    ],
  },
  {
    name: 'voicemod',
    label: 'Voicemod',
    hint: 'Get your Client Key from Voicemod → Settings → Voicemod SDK / Websocket API.',
    helpUrl: 'https://control.voicemod.net/',
    helpLabel: 'Voicemod app settings',
    fields: [
      { key: 'url', label: 'WebSocket URL', type: 'text', placeholder: 'ws://localhost:59129/v1' },
      { key: 'clientKey', label: 'Client Key', type: 'password', secret: true },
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
    name: 'kick',
    label: 'Kick',
    hint: "Best-effort — Kick's public API/webhook details are not fully verifiable from here; confirm event names and signature verification against a live Kick account before relying on this in production.",
    helpUrl: 'https://docs.kick.com',
    helpLabel: 'Kick API docs',
    fields: [
      { key: 'clientId', label: 'Client ID', type: 'password', secret: true },
      { key: 'clientSecret', label: 'Client Secret', type: 'password', secret: true },
      { key: 'webhookSecret', label: 'Webhook Signing Key', type: 'password', secret: true },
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
    name: 'midi',
    label: 'MIDI',
    fields: [{ key: 'inputPortName', label: 'Input Port Name', type: 'text' }],
  },
  {
    name: 'discord',
    label: 'Discord',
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
    ],
  },
];

export function schemaFor(name: string): IntegrationTypeSchema | undefined {
  return INTEGRATION_TYPES.find((t) => t.name === name);
}
