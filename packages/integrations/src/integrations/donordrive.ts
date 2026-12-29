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
 * Multiple named drives (Phase: "multiple DonorDrives, like x32's multiple mixers"): same
 * generic-named-instances shape as http-poll.ts/websocket-client.ts — each row in
 * donorDriveInstances is its own domain+participantId+interval, independently toggle-able and
 * polled on its own timer, instead of the single domain/participantId this module used to read
 * off `deps.config`. Per-instance donation dedupe (the "have I already published this donation"
 * baseline) lives in Redis keyed by the row's numeric id rather than participantId — an id is
 * stable and unique per row for the row's lifetime, whereas two instances could theoretically
 * point at the same participantId (e.g. testing against the same page from two configs).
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

import { schema } from '@streamtool/db';
import { assertPublicUrl, asyncHandler, createLogger, guardedFetch } from '@streamtool/shared';
import { eq } from 'drizzle-orm';
import type { Router } from 'express';
import { syntheticUserId } from '../identity.js';
import type { IntegrationDeps, IntegrationModule, RunningIntegration } from '../types.js';

const log = createLogger('integrations');

/** DonorDrive's own stated rate-limit guidance: "Please limit requests to one every 15 seconds." */
const MIN_POLL_MS = 15_000;
const DEFAULT_POLL_MS = 30_000;
const FETCH_TIMEOUT_MS = 10_000;
const DONATIONS_PAGE_SIZE = 100;
const REDIS_KEY_PREFIX = 'integrations:donordrive:lastDonationId:';

interface InstanceRow {
  id: number;
  name: string;
  domain: string;
  participantId: string;
  pollIntervalMs: number;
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

const settingsOf = (row: InstanceRow) =>
  JSON.stringify([row.id, row.domain, row.participantId, row.pollIntervalMs]);

function create(deps: IntegrationDeps): RunningIntegration {
  const timers = new Map<string, NodeJS.Timeout>();
  /** The settings each timer was started with, to leave it alone while they stay the same. */
  const started = new Map<string, string>();
  const inFlight = new Set<string>();
  let running = false;

  function redisKey(row: InstanceRow): string {
    return `${REDIS_KEY_PREFIX}${row.id}`;
  }

  async function loadRows(): Promise<InstanceRow[]> {
    const rows = await deps.db
      .select()
      .from(schema.donorDriveInstances)
      .where(eq(schema.donorDriveInstances.enabled, true));
    return rows as InstanceRow[];
  }

  async function poll(row: InstanceRow): Promise<void> {
    if (inFlight.has(row.name)) return; // previous poll of this instance hasn't finished — don't stack requests
    inFlight.add(row.name);
    try {
      const url = `https://${row.domain}/api/participants/${encodeURIComponent(row.participantId)}/donations?limit=${DONATIONS_PAGE_SIZE}`;
      // domain is streamer-supplied; guard against SSRF same as http-poll/websocket-client — see
      // net-guard.ts's own doc comment for why this is guardedFetch rather than a separate
      // assertPublicUrl check followed by plain fetch (C4).
      const res = await guardedFetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
      if (!res.ok) {
        log.error(`donordrive "${row.name}": poll request failed`, { status: res.status });
        return;
      }
      const donations = (await res.json()) as DonorDriveDonation[];
      if (!Array.isArray(donations) || donations.length === 0) return;

      const lastSeenId = await deps.redis.get(redisKey(row));
      const fresh = findNewDonations(donations, lastSeenId);

      for (const donation of fresh) {
        const displayName = donation.displayName?.trim() || 'Anonymous Donor';
        const userId = donation.donorID
          ? `donordrive:${donation.donorID}`
          : syntheticUserId(displayName);
        await deps.publish({
          platform: 'donordrive',
          type: 'donation',
          source: { userId, username: displayName, displayName },
          data: {
            amount: donation.amount,
            message: donation.message ?? undefined,
            donationId: donation.donationID,
            sentAt: donation.createdDateUTC,
            instanceName: row.name,
          },
          raw: donation,
        });
      }

      // Always advance the baseline to the current top donation, even when fresh is empty
      // (first poll ever) — this is what prevents a restart replaying the whole history.
      await deps.redis.set(redisKey(row), donations[0].donationID);
    } catch (err) {
      log.error(`donordrive "${row.name}": poll failed`, { error: (err as Error).message });
    } finally {
      inFlight.delete(row.name);
    }
  }

  function startInstance(row: InstanceRow): void {
    stopInstance(row.name);
    const intervalMs = Math.max(MIN_POLL_MS, row.pollIntervalMs);
    const timer = setInterval(() => void poll(row), intervalMs);
    timers.set(row.name, timer);
    started.set(row.name, settingsOf(row));
    void poll(row); // establish baseline / catch up immediately rather than waiting a full interval
  }

  function stopInstance(name: string): void {
    const timer = timers.get(name);
    if (timer) clearInterval(timer);
    timers.delete(name);
    started.delete(name);
  }

  async function reconcile(): Promise<void> {
    const rows = await loadRows();
    const wanted = new Set(rows.map((r) => r.name));
    for (const name of [...timers.keys()]) {
      if (!wanted.has(name)) stopInstance(name);
    }
    for (const row of rows) {
      if (started.get(row.name) !== settingsOf(row)) startInstance(row);
    }
  }

  return {
    name: 'donordrive',
    async enable() {
      running = true;
      await reconcile();
    },
    async disable() {
      running = false;
      for (const name of [...timers.keys()]) stopInstance(name);
    },
    refresh: reconcile,
    isConnected() {
      return running && timers.size > 0;
    },
    registerRoutes(router: Router) {
      router.get(
        '/instances',
        asyncHandler(async (_req, res) => {
          const rows = await deps.db.select().from(schema.donorDriveInstances);
          res.json(rows);
        }),
      );
      router.post(
        '/instances',
        asyncHandler(async (req, res) => {
          const body = req.body as Partial<InstanceRow> & { enabled?: boolean };
          if (!body.name || !body.domain || !body.participantId) {
            res.status(400).json({ error: 'name, domain, and participantId are required' });
            return;
          }
          try {
            await assertPublicUrl(`https://${body.domain}`);
          } catch (err) {
            res.status(400).json({ error: (err as Error).message });
            return;
          }
          await deps.db.insert(schema.donorDriveInstances).values({
            name: body.name,
            domain: body.domain,
            participantId: body.participantId,
            pollIntervalMs: Math.max(MIN_POLL_MS, body.pollIntervalMs ?? DEFAULT_POLL_MS),
            enabled: body.enabled ?? true,
          });
          if (running) await reconcile();
          res.status(201).json({ ok: true });
        }),
      );
      router.delete(
        '/instances/:name',
        asyncHandler(async (req, res) => {
          await deps.db
            .delete(schema.donorDriveInstances)
            .where(eq(schema.donorDriveInstances.name, req.params.name));
          stopInstance(req.params.name);
          res.json({ ok: true });
        }),
      );
    },
  };
}

export const donorDriveModule: IntegrationModule = {
  name: 'donordrive',
  instances: true,
  create,
};
