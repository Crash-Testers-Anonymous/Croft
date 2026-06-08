/**
 * SSRF guard for any outbound request built from streamer-supplied input — core's http.request
 * action step, and the generic integrations that poll or connect to a caller-supplied endpoint
 * (http-poll, websocket-client). Resolves the hostname and refuses anything outside the public
 * unicast range: loopback, link-local (including 169.254.169.254, the cloud metadata endpoint
 * every SSRF writeup targets first), RFC1918 private ranges, carrier-grade NAT, and other
 * reserved/special-use ranges. Checked at request time, not just when the target is saved or an
 * instance is created, since DNS can rebind between the two.
 *
 * (Consolidated from what used to be two near-identical copies — packages/core's
 * ssrf-guard.ts, which hand-rolled its own CIDR table, and packages/integrations's
 * net-guard.ts. This keeps integrations' ipaddr.js-backed range check, since a maintained
 * library covers more special-use ranges than a hand-rolled CIDR list and needs no upkeep as
 * IANA registers new ones.)
 */
import { lookup } from 'node:dns/promises';
import ipaddr from 'ipaddr.js';

/** What core's http.request action step needs — nothing but plain HTTP(S). */
export const HTTP_PROTOCOLS: ReadonlySet<string> = new Set(['http:', 'https:']);

/** What the generic WebSocket Client / HTTP Poll integrations need — both also accept ws(s). */
export const WS_PROTOCOLS: ReadonlySet<string> = new Set(['http:', 'https:', 'ws:', 'wss:']);

export async function assertPublicUrl(
  raw: string,
  allowedProtocols: ReadonlySet<string> = HTTP_PROTOCOLS,
): Promise<void> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`invalid URL: ${raw}`);
  }
  if (!allowedProtocols.has(url.protocol)) {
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
