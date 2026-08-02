/**
 * Kick webhook receiver (best-effort). Kick (kick.com) has a real, documented
 * public API at docs.kick.com — OAuth2 (client-credentials for app-level
 * access, authorization-code for user-level scopes), and webhook-based event
 * delivery: an app subscribes to event topics via the API, then Kick POSTs
 * signed payloads to a configured webhook URL for chat messages, follows,
 * subscriptions, and gifted subs. That's the shape this module is built
 * around, matching this codebase's webhook-receiver template (patreon.ts:
 * `registerRoutes(router)`, signature verification, `isDuplicateDelivery`
 * for retry-safety).
 *
 * BEST-EFFORT IMPLEMENTATION — UNVERIFIED AGAINST A LIVE KICK ACCOUNT:
 * this MCP session has no live web access to docs.kick.com (their docs site
 * blocks automated fetching), so the specifics below are built from general
 * knowledge of Kick's public API rather than a confirmed capture — same
 * "flag every uncertain specific, don't fabricate a confident-looking wrong
 * answer" treatment this codebase already gives tits.ts and voicemod.ts.
 * Every `// UNVERIFIED:` comment below needs confirming against a real Kick
 * developer account + live webhook delivery before this is production-solid:
 *   - UNVERIFIED: exact webhook event-type strings. Kick's docs describe
 *     topics resembling `chat.message.sent`, `channel.followed`,
 *     `channel.subscription.new`/`channel.subscription.renewal`, and
 *     `channel.subscription.gifts` — the strings below are my best
 *     recollection, not a confirmed capture of a real payload's event-type
 *     field or header.
 *   - UNVERIFIED: which header actually carries the event-type string
 *     (assumed `Kick-Event-Type` below, mirroring Twitch EventSub's
 *     `Twitch-Eventsub-Message-Type` naming convention, which Kick's API
 *     design is known to broadly resemble — not confirmed).
 *   - UNVERIFIED: signature verification algorithm/header. Kick is
 *     documented to sign webhook payloads asymmetrically (verify with a
 *     public key Kick publishes, rather than a shared HMAC secret like
 *     Patreon/StreamElements) — but the exact header name, signing
 *     algorithm (assumed RSA-SHA256 below), and where/how the public key is
 *     fetched (a `/public-key` endpoint vs. a value embedded in the docs)
 *     are not confirmed here. Because of this, signature verification below
 *     is implemented behind a `webhookSecret` config field that a streamer
 *     pastes in manually (an HMAC-style pasted secret, NOT Kick's real
 *     asymmetric public-key model) as a stand-in until the real mechanism is
 *     confirmed and this file is updated to fetch/cache Kick's actual public
 *     key instead.
 *   - UNVERIFIED: exact inbound JSON field names for chat/follow/subscribe
 *     payloads (sender/user object shape, message content field, gift-sub
 *     count field, etc.) — parsing below is deliberately defensive/tolerant
 *     of a couple of plausible variants, same approach as tits.ts, rather
 *     than assuming one exact schema.
 *   - UNVERIFIED: exact API base URL for the OAuth token/webhook-subscribe
 *     endpoints this module would need to call to actually register
 *     subscriptions (kick.com vs. api.kick.com vs. id.kick.com) — not
 *     implemented here at all; `clientId`/`clientSecret` are collected in
 *     config for that future work but are NOT currently used to call
 *     anything, since which endpoints to call is itself unverified.
 *
 * Chat command parsing (`!`-prefixed messages → chat.command) mirrors
 * packages/twitch/src/chat.ts and packages/tiktok/src/normalize.ts's exact
 * command/args split so the platform-agnostic trigger matching
 * (conditions.ts's extractField with field: 'command') works identically
 * for Kick as every other platform.
 */
import { createHash, createHmac } from 'node:crypto';
import { asyncHandler } from '@streamtool/shared';
import type { Request, Router } from 'express';
import { syntheticUserId } from '../identity.js';
import type { IntegrationDeps, IntegrationModule, RunningIntegration } from '../types.js';
import { secretsMatch } from '../webhook-auth.js';
import { isDuplicateDelivery } from '../webhook-dedupe.js';

const DEDUPE_TTL_SECONDS = 24 * 60 * 60;

interface KickConfig {
  clientId?: string;
  clientSecret?: string;
  /** Stand-in for Kick's real (unverified) signature mechanism — see file header. A pasted
   * shared secret used for HMAC-SHA256 verification of the raw request body, NOT confirmed to
   * be how Kick's webhooks actually work (their docs describe public-key/asymmetric signing). */
  webhookSecret?: string;
}

interface KickUser {
  id?: number | string;
  username?: string;
  displayName?: string;
  display_name?: string;
  profile_picture?: string;
  avatar?: string;
}

// UNVERIFIED: exact field names for each event's payload shape below —
// deliberately loose/defensive, see file header.
interface KickChatMessagePayload {
  sender?: KickUser;
  user?: KickUser;
  content?: string;
  message?: string;
}

interface KickFollowPayload {
  follower?: KickUser;
  user?: KickUser;
}

interface KickSubscriptionPayload {
  subscriber?: KickUser;
  user?: KickUser;
  months?: number;
  duration?: number;
  gifter?: KickUser;
  gifted_usernames?: string[];
  giftees?: KickUser[];
}

function pickString(...candidates: unknown[]): string | undefined {
  for (const c of candidates) {
    if (typeof c === 'string' && c.length > 0) return c;
  }
  return undefined;
}

function kickUserSource(user: KickUser | undefined, fallbackName = 'unknown') {
  const displayName =
    pickString(user?.displayName, user?.display_name, user?.username) ?? fallbackName;
  const userId = user?.id !== undefined ? `kick:${user.id}` : syntheticUserId(displayName);
  return {
    userId,
    username: pickString(user?.username, displayName) ?? displayName,
    displayName,
    avatarUrl: pickString(user?.profile_picture, user?.avatar),
  };
}

/**
 * UNVERIFIED signature check — see file header. Verifies an HMAC-SHA256 over
 * the raw request body against `webhookSecret`, in a header assumed to be
 * `Kick-Signature` (not confirmed). Kick's real webhook signing is believed
 * to be asymmetric (public-key based), not shared-secret HMAC — this exists
 * as a safety gate until the real mechanism is confirmed, not as a
 * guaranteed-correct implementation of Kick's actual protocol.
 */
export function verifySignature(req: Request, secret: string): boolean {
  const signature = req.header('kick-signature');
  const rawBody = (req as Request & { rawBody?: Buffer }).rawBody;
  if (!rawBody) return false;
  const expected = createHmac('sha256', secret).update(rawBody).digest('hex');
  return secretsMatch(signature, expected);
}

function create(deps: IntegrationDeps): RunningIntegration {
  const config = deps.config as KickConfig;
  let connected = false;

  return {
    name: 'kick',
    async enable() {
      connected = true;
    },
    async disable() {
      connected = false;
    },
    isConnected() {
      return connected;
    },
    registerRoutes(router: Router) {
      router.post(
        '/webhook',
        asyncHandler(async (req, res) => {
          if (!config.webhookSecret || !verifySignature(req, config.webhookSecret)) {
            res.status(401).json({ error: 'invalid signature' });
            return;
          }

          // UNVERIFIED: Kick's delivery-id header name, if one exists at all — falls back to
          // hashing the raw body (same fallback pattern as patreon.ts) when there's nothing to
          // key dedup on directly.
          const deliveryId =
            req.header('kick-event-message-id') ??
            (() => {
              const rawBody = (req as Request & { rawBody?: Buffer }).rawBody;
              return rawBody ? createHash('sha256').update(rawBody).digest('hex') : undefined;
            })();
          if (deliveryId) {
            if (await isDuplicateDelivery(deps.redis, 'kick', deliveryId, DEDUPE_TTL_SECONDS)) {
              res.status(200).json({ ok: true, duplicate: true });
              return;
            }
          }

          // UNVERIFIED: header name and exact event-type strings — see file header.
          const eventType = req.header('kick-event-type') ?? '';
          const payload = req.body as Record<string, unknown>;

          switch (eventType) {
            case 'chat.message.sent': {
              const msg = payload as KickChatMessagePayload;
              const text = (pickString(msg.content, msg.message) ?? '').trim();
              if (!text) {
                res.status(202).json({ ignored: true });
                return;
              }
              const isCommand = text.startsWith('!');
              const [commandName, ...args] = isCommand ? text.slice(1).split(' ') : [];
              await deps.publish({
                platform: 'kick',
                type: isCommand ? 'chat.command' : 'chat.message',
                source: kickUserSource(msg.sender ?? msg.user),
                data: isCommand ? { command: commandName, args, rawText: text } : { text },
                raw: payload,
              });
              break;
            }
            case 'channel.followed': {
              const f = payload as KickFollowPayload;
              await deps.publish({
                platform: 'kick',
                type: 'follow',
                source: kickUserSource(f.follower ?? f.user),
                data: {},
                raw: payload,
              });
              break;
            }
            case 'channel.subscription.new':
            case 'channel.subscription.renewal': {
              const s = payload as KickSubscriptionPayload;
              const months = s.months ?? s.duration;
              await deps.publish({
                platform: 'kick',
                type: months && months > 1 ? 'subscribe.milestone' : 'subscribe',
                source: kickUserSource(s.subscriber ?? s.user),
                data: { months },
                raw: payload,
              });
              break;
            }
            case 'channel.subscription.gifts': {
              const s = payload as KickSubscriptionPayload;
              const gifteeCount = s.giftees?.length ?? s.gifted_usernames?.length ?? 1;
              await deps.publish({
                platform: 'kick',
                type: 'subscribe.gift',
                source: kickUserSource(s.gifter),
                data: { count: gifteeCount },
                raw: payload,
              });
              break;
            }
            default:
              res.status(202).json({ ignored: true });
              return;
          }
          res.status(200).json({ ok: true });
        }),
      );
    },
  };
}

export const kickModule: IntegrationModule = {
  name: 'kick',
  configSchema: {
    type: 'object',
    properties: {
      clientId: { type: 'string' },
      clientSecret: { type: 'string' },
      webhookSecret: { type: 'string' },
    },
  },
  secretFields: ['clientId', 'clientSecret', 'webhookSecret'],
  create,
};
