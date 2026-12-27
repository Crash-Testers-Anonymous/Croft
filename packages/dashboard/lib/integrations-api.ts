/** Calls to the integrations service's own routes. See lib/integrations-status.ts. */
const INTEGRATIONS_URL = process.env.INTEGRATIONS_URL ?? 'http://integrations:4004';
const SERVICE_TOKEN = process.env.SERVICE_TOKEN;

export async function integrationsFetch(path: string, body?: unknown): Promise<Response> {
  return fetch(`${INTEGRATIONS_URL}${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      'content-type': 'application/json',
      ...(SERVICE_TOKEN ? { authorization: `Bearer ${SERVICE_TOKEN}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    cache: 'no-store',
    signal: AbortSignal.timeout(10_000),
  });
}
