/**
 * Live connection status per integration, straight from the integrations service's own
 * GET /integrations (packages/integrations/src/http.ts) — the `integrations` DB table only says
 * "enabled," not "actually connected right now." Without this, a misconfigured/unreachable
 * integration (wrong OBS host/port, bad password, OBS not running) looks identical on the
 * Dashboard to a correctly-connected one: both just show as "enabled." Matches
 * lib/tiktok-status.ts's own doc comment for the same reasoning, generalized to every integration
 * instead of just TikTok.
 */
const INTEGRATIONS_URL = process.env.INTEGRATIONS_URL ?? 'http://integrations:4004';
const SERVICE_TOKEN = process.env.SERVICE_TOKEN;
const REQUEST_TIMEOUT_MS = 5_000;

export interface IntegrationLiveStatus {
  name: string;
  enabled: boolean;
  connected: boolean;
  lastError: string | null;
}

/** Never throws — an unreachable integrations service means every card just shows no live status,
 * not a broken page. */
export async function fetchIntegrationStatuses(): Promise<Map<string, IntegrationLiveStatus>> {
  try {
    const res = await fetch(`${INTEGRATIONS_URL}/integrations`, {
      headers: SERVICE_TOKEN ? { authorization: `Bearer ${SERVICE_TOKEN}` } : {},
      cache: 'no-store',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!res.ok) return new Map();
    const body = (await res.json()) as IntegrationLiveStatus[];
    return new Map(body.map((s) => [s.name, s]));
  } catch {
    return new Map();
  }
}
