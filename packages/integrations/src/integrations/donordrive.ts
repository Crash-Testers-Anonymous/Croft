/**
 * DonorDrive Public API poller (Extra Life and other DonorDrive-hosted charity fundraising
 * platforms) — https://github.com/DonorDrive/PublicAPI. Confirmed via that repo's docs: there
 * is no webhook/push mechanism of any kind, only a REST API meant to be polled. The docs
 * themselves say as much: "Please limit requests to one every 15 seconds... use `etag`/
 * `if-none-match` to reduce network overhead." Reading a participant's fundraising page data is
 * unauthenticated — no API key, OAuth, or secret of any kind is required or even offered for
 * this endpoint; DonorDrive's docs note the plain `/api/participants` collection endpoint "may
 * require additional credentials" for future support, but the per-participant donations feed
 * used here does not.
 *
 * The API is hosted per-organization (e.g. `https://testdrive.donordrive.com/api/...`), not
 * under a single shared host — there's no one `api.donordrive.com` to hit for arbitrary
 * participants, so `domain` is a required config field alongside `participantId`.
 *
 * The generic `http-poll` connector (see http-poll.ts) is NOT a substitute for this despite also
 * being a JSON-over-HTTP poller, for two concrete reasons rather than a stylistic preference:
 *   1. http-poll only tracks one JSONPath-extracted value and diffs it against its previous
 *      value — it has no concept of "here are the N donations that arrived since I last
 *      checked." If three donations land in one poll interval (exactly the scenario a donation
 *      drive exists for), http-poll fires at most one http.poll.change event, silently dropping
 *      the other donations from any alert/TTS/points trigger relying on them.
 *   2. http-poll's StreamEvent always has `source` set to the poll instance's own name (not the
 *      donor) and always publishes as `platform: 'http-poll'` / `type: 'http.poll.change'` — it
 *      has no way to map fields into per-donor `source.userId`/`displayName`. Every other
 *      donation-shaped integration in this service (paypal.ts, kofi.ts, streamelements.ts) sets
 *      `source` to the actual donor so per-donor triggers/loyalty/shoutouts work; http-poll
 *      structurally cannot do that.
 *
 * Registration fees (`isRegFee: true`) are filtered out — those are the participant's own
 * event signup charge, not a gift from a donor, and would misrepresent the participant as
 * having donated to themselves on every stream where they configured this integration.
 *
 * Note: DonorDrive's donation object has no `currency` field in the documented schema (see
 * resources/donations.md) — accounts are presumably single-currency per DonorDrive instance.
 * `data.currency` is omitted rather than guessed; a human should confirm whether this ever
 * varies for non-US DonorDrive deployments before this integration is used for one.
 */

import type { StreamEvent } from '@streamtool/shared';
import { assertPublicUrl, createLogger } from '@streamtool/shared';
import { syntheticUserId } from '../identity.js';
import type { IntegrationDeps, IntegrationModule, RunningIntegration } from '../types.js';

const log = createLogger('integrations');

/** DonorDrive's own stated rate-limit guidance: "Please limit requests to one every 15 seconds." */
const MIN_POLL_MS = 15_000;
const DEFAULT_POLL_MS = 30_000;
const FETCH_TIMEOUT_MS = 10_000;
const DONATIONS_PAGE_SIZE = 100;
const REDIS_KEY_PREFIX = 'integrations:donordrive:lastDonationId:';

interface DonorDriveConfig {
  /** The org's DonorDrive host, e.g. "www.extra-life.org" or "testdrive.donordrive.com" — the
   * API is hosted per-organization, there is no single shared host for all participants. */
  domain?: string;
  /** Numeric participantID or urlAlias, found in the participant's Fundraising Page URL. */
  participantId?: string;
  pollIntervalMs?: number;
}

/** Shape of one entry from GET /api/participants/{id}/donations — see
 * https://github.com/DonorDrive/PublicAPI/blob/master/resources/donations.md. Only the fields
 * this integration actually uses are declared; the real payload has more. */
export interface DonorDriveDonation {
  donationID: string;
  displayName?: string;
  donorID?: string;
  amount: number;
  message?: string | null;
  isRegFee?: boolean;
  createdDateUTC: string;
}

/**
 * Pure diff logic, split out from poll() so it's unit-testable without a network or a timer:
 * given the API's default newest-first donations page and the last donation ID we've already
 * published, returns the donations that are new since then, oldest-first (so callers publish in
 * the order they actually occurred). Registration fees are excluded — they're not gifts from a
 * donor. `lastSeenId === null` means "never polled before" and intentionally returns no
 * donations — the first poll after a fresh install/restart establishes a baseline instead of
 * replaying a participant's entire donation history as new.
 */
export function findNewDonations(
  donations: DonorDriveDonation[],
  lastSeenId: string | null,
): DonorDriveDonation[] {
  if (lastSeenId === null) return [];
  const boundary = donations.findIndex((d) => d.donationID === lastSeenId);
  const fresh = boundary === -1 ? donations : donations.slice(0, boundary);
  return fresh.filter((d) => !d.isRegFee).reverse();
}

function create(deps: IntegrationDeps): RunningIntegration {
  const config = deps.config as DonorDriveConfig;
  let timer: NodeJS.Timeout | null = null;
  let running = false;
  let inFlight = false;

  function redisKey(): string {
    return `${REDIS_KEY_PREFIX}${config.participantId}`;
  }

  async function poll(): Promise<void> {
    if (inFlight) return; // previous poll hasn't finished — don't stack requests
    if (!config.domain || !config.participantId) return;
    inFlight = true;
    try {
      const url = `https://${config.domain}/api/participants/${encodeURIComponent(config.participantId)}/donations?limit=${DONATIONS_PAGE_SIZE}`;
      await assertPublicUrl(url); // domain is streamer-supplied; guard against SSRF same as http-poll/websocket-client
      const res = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
      if (!res.ok) {
        log.error('donordrive: poll request failed', { status: res.status });
        return;
      }
      const donations = (await res.json()) as DonorDriveDonation[];
      if (!Array.isArray(donations) || donations.length === 0) return;

      const lastSeenId = await deps.redis.get(redisKey());
      const fresh = findNewDonations(donations, lastSeenId);

      for (const donation of fresh) {
        const displayName = donation.displayName?.trim() || 'Anonymous Donor';
        const userId = donation.donorID
          ? `donordrive:${donation.donorID}`
          : syntheticUserId(displayName);
        await deps.publish({
          // Cast needed until 'donordrive' is added to @streamtool/shared's Platform union —
          // see this repo's PR/commit notes for the exact addition required in types.ts.
          platform: 'donordrive' as StreamEvent['platform'],
          type: 'donation',
          source: { userId, username: displayName, displayName },
          data: {
            amount: donation.amount,
            message: donation.message ?? undefined,
            donationId: donation.donationID,
          },
          raw: donation,
        });
      }

      // Always advance the baseline to the current top donation, even when fresh is empty
      // (first poll ever) — this is what prevents a restart replaying the whole history.
      await deps.redis.set(redisKey(), donations[0].donationID);
    } catch (err) {
      log.error('donordrive: poll failed', { error: (err as Error).message });
    } finally {
      inFlight = false;
    }
  }

  return {
    name: 'donordrive',
    async enable() {
      running = true;
      const intervalMs = Math.max(MIN_POLL_MS, config.pollIntervalMs ?? DEFAULT_POLL_MS);
      timer = setInterval(() => void poll(), intervalMs);
      void poll(); // establish baseline / catch up immediately rather than waiting a full interval
    },
    async disable() {
      running = false;
      if (timer) clearInterval(timer);
      timer = null;
    },
    isConnected() {
      return running;
    },
  };
}

export const donorDriveModule: IntegrationModule = {
  name: 'donordrive',
  configSchema: {
    type: 'object',
    properties: {
      domain: { type: 'string' },
      participantId: { type: 'string' },
      pollIntervalMs: { type: 'number' },
    },
    required: ['domain', 'participantId'],
  },
  create,
};
