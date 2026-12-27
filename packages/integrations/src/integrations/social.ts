/**
 * Bluesky and Mastodon (STREAM-34). The go-live posting itself runs from social/golive.ts; these
 * modules give each account a card on the Integrations page and the action steps bluesky.post and
 * mastodon.post.
 */
import { createLogger } from '@streamtool/shared';
import { SECRET_FIELDS } from '../social/golive.js';
import { NETWORK_CLIENTS, type NetworkName } from '../social/networks.js';
import { fitPost, neutraliseMentions } from '../social/post-text.js';
import type { IntegrationModule } from '../types.js';

const log = createLogger('integrations');

const COMMON_FIELDS = {
  template: { type: 'string' },
  link: { type: 'string' },
  delaySeconds: { type: 'number' },
  updateOnEnd: { type: 'boolean' },
  deleteOnEnd: { type: 'boolean' },
  endTemplate: { type: 'string' },
  endDelayMinutes: { type: 'number' },
};

function socialModule(name: NetworkName, fields: Record<string, unknown>): IntegrationModule {
  return {
    name,
    configSchema: { type: 'object', properties: { ...fields, ...COMMON_FIELDS } },
    commandTypes: [`${name}.post`],
    secretFields: SECRET_FIELDS[name],
    create({ config }) {
      let enabled = false;
      let error: string | null = null;
      const client = NETWORK_CLIENTS[name];
      return {
        name,
        async enable() {
          enabled = true;
          error = client.isConfigured(config) ? null : 'Account details are missing.';
        },
        async disable() {
          enabled = false;
        },
        isConnected: () => enabled && error === null,
        lastError: () => error,
        async handleCommand(_type, payload) {
          if (!enabled || !client.isConfigured(config)) {
            return { ok: false, error: `${name} is not set up` };
          }
          const raw = String(payload.message ?? '').trim();
          // The message may quote chat, so mentions are off unless the step asks for them.
          const message = payload.allowMentions ? raw : neutraliseMentions(raw);
          if (!message) return { ok: false, error: 'message is empty' };
          const text = fitPost(
            '{title}',
            { title: message, game: '', link: '', platforms: '' },
            client.limit,
            client.length,
          );
          try {
            await client.post(config, text, client.newRecordKey(`step-${Date.now()}`));
            error = null;
            return { ok: true };
          } catch (err) {
            error = (err as Error).message;
            log.warn(`${name}.post failed`, { error });
            return { ok: false, error };
          }
        },
      };
    },
  };
}

export const blueskyModule = socialModule('bluesky', {
  identifier: { type: 'string' },
  appPassword: { type: 'string' },
  service: { type: 'string' },
});

export const mastodonModule = socialModule('mastodon', {
  instanceUrl: { type: 'string' },
  accessToken: { type: 'string' },
  visibility: { type: 'string' },
});
