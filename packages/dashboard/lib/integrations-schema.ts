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

export type FieldType = 'text' | 'password' | 'number' | 'json';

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
  fields: IntegrationField[];
}

export const INTEGRATION_TYPES: IntegrationTypeSchema[] = [
  {
    name: 'streamelements',
    label: 'StreamElements',
    fields: [{ key: 'secret', label: 'Webhook Secret', type: 'password', secret: true }],
  },
  {
    name: 'pulsoid',
    label: 'Pulsoid',
    hint: 'Live heart-rate overlay data.',
    fields: [{ key: 'accessToken', label: 'Access Token', type: 'password', secret: true }],
  },
  {
    name: 'kofi',
    label: 'Ko-fi',
    fields: [
      { key: 'verificationToken', label: 'Verification Token', type: 'password', secret: true },
    ],
  },
  {
    name: 'patreon',
    label: 'Patreon',
    fields: [{ key: 'webhookSecret', label: 'Webhook Secret', type: 'password', secret: true }],
  },
  {
    name: 'throne',
    label: 'Throne',
    fields: [{ key: 'secret', label: 'Webhook Secret', type: 'password', secret: true }],
  },
  {
    name: 'obs',
    label: 'OBS',
    hint: 'OBS WebSocket (v5) — Tools → WebSocket Server Settings in OBS.',
    fields: [
      { key: 'url', label: 'WebSocket URL', type: 'text', placeholder: 'ws://localhost:4455' },
      { key: 'password', label: 'Password', type: 'password', secret: true },
    ],
  },
  {
    name: 'vtubestudio',
    label: 'VTube Studio',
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
    fields: [
      { key: 'commandPrefix', label: 'Command Prefix', type: 'text', placeholder: '!' },
      {
        key: 'botToken',
        label: 'Bot Token (optional — for inbound commands)',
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
    ],
  },
];

export function schemaFor(name: string): IntegrationTypeSchema | undefined {
  return INTEGRATION_TYPES.find((t) => t.name === name);
}
