/**
 * SSRF guard for the two generic integrations (http-poll, websocket-client),
 * which both let an unauthenticated caller (before the auth middleware) or
 * a misconfigured streamer point this service's own network egress at an
 * arbitrary host — cloud metadata endpoints, internal admin APIs, other
 * containers on the compose network — and read the response back out
 * through STREAM_EVENTS_CHANNEL. Call this both when an instance is created
 * AND right before every connect/fetch: DNS can rebind between the two.
 */
import { lookup } from 'node:dns/promises';
import ipaddr from 'ipaddr.js';

const ALLOWED_PROTOCOLS = new Set(['http:', 'https:', 'ws:', 'wss:']);

export async function assertPublicUrl(raw: string): Promise<void> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`invalid URL: ${raw}`);
  }
  if (!ALLOWED_PROTOCOLS.has(url.protocol)) {
    throw new Error(`unsupported protocol "${url.protocol}"`);
  }

  let address: string;
  try {
    address = (await lookup(url.hostname)).address;
  } catch {
    throw new Error(`could not resolve host "${url.hostname}"`);
  }

  const range = ipaddr.parse(address).range();
  if (range !== 'unicast') {
    throw new Error(
      `refusing to connect to ${range} address ${address} (resolved from ${url.hostname})`,
    );
  }
}
