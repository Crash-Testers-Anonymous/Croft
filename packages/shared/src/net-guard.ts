/**
 * SSRF guard for any outbound request built from streamer-supplied input — core's http.request
 * action step, and the generic integrations that poll or connect to a caller-supplied endpoint
 * (http-poll, websocket-client, donordrive). Refuses anything outside the public unicast range:
 * loopback, link-local (including 169.254.169.254, the cloud metadata endpoint every SSRF
 * writeup targets first), RFC1918 private ranges, carrier-grade NAT, and other reserved/
 * special-use ranges.
 *
 * (Consolidated from what used to be two near-identical copies — packages/core's
 * ssrf-guard.ts, which hand-rolled its own CIDR table, and packages/integrations's
 * net-guard.ts. This keeps integrations' ipaddr.js-backed range check, since a maintained
 * library covers more special-use ranges than a hand-rolled CIDR list and needs no upkeep as
 * IANA registers new ones.)
 *
 * C4 in the engineering review: the previous version resolved the hostname ONCE (a single A
 * record, no `{ all: true }`), validated that one address, and returned — the caller then made
 * the real request against the ORIGINAL HOSTNAME STRING, triggering a second, unvalidated DNS
 * resolution. An attacker-controlled domain with TTL 0 could return a public IP for the check and
 * 169.254.169.254/10.x/127.0.0.1 for the real request (classic TOCTOU/DNS-rebinding SSRF).
 *
 * Fixed by resolving ALL addresses up front (`{ all: true }`) AND by handing the caller a
 * `lookup` function — a Node `dns.lookup`-compatible callback — that re-validates on EVERY call,
 * not just once. Passed straight through to whatever performs the real connection (an undici
 * `Agent`'s `connect.lookup` for `fetch`, or the `ws` package's own `lookup` option), this closes
 * the gap even against a redirect mid-request: undici opens a NEW connection for a redirect
 * target through the same dispatcher, which routes through the same validating `lookup` again,
 * so a redirect to an unvalidated host is caught instead of silently followed.
 */
import type { LookupAddress } from 'node:dns';
import { lookup as dnsLookup } from 'node:dns/promises';
import type { LookupFunction } from 'node:net';
import ipaddr from 'ipaddr.js';
import { Agent, type RequestInit as UndiciRequestInit, fetch as undiciFetch } from 'undici';

export type { LookupFunction };

/** What core's http.request action step needs — nothing but plain HTTP(S). */
export const HTTP_PROTOCOLS: ReadonlySet<string> = new Set(['http:', 'https:']);

/** What the generic WebSocket Client / HTTP Poll integrations need — both also accept ws(s). */
export const WS_PROTOCOLS: ReadonlySet<string> = new Set(['http:', 'https:', 'ws:', 'wss:']);

/** Distinguishes "we resolved fine but the address is blocked" from a genuine DNS resolution
 * failure, so assertPublicUrl's initial check can give each its own specific error message
 * without resorting to string-matching another error's `.message`. */
export class SsrfBlockedAddressError extends Error {}

function rejectNonUnicast(addrs: LookupAddress[], hostname: string): void {
  for (const a of addrs) {
    const range = ipaddr.parse(a.address).range();
    if (range !== 'unicast') {
      throw new SsrfBlockedAddressError(
        `refusing to connect to ${range} address ${a.address} (resolved from ${hostname})`,
      );
    }
  }
}

/** Returns a `dns.lookup`-compatible function that resolves normally but errors out (via the
 * callback's `err`) if ANY resolved address falls outside the public unicast range — checked on
 * every call, so it's safe to hand to something that connects more than once against the same
 * lookup (redirects, reconnects). See this module's own doc comment for the full C4 rationale. */
export function createSsrfSafeLookup(): LookupFunction {
  return (hostname, options, callback) => {
    dnsLookup(hostname, { all: true })
      .then((addrs) => {
        rejectNonUnicast(addrs, hostname);
        if (options?.all) {
          callback(null, addrs);
        } else {
          const first = addrs[0];
          callback(null, first.address, first.family);
        }
      })
      .catch((err: unknown) => {
        callback(err instanceof Error ? err : new Error(String(err)), '', 4);
      });
  };
}

export interface GuardedUrl {
  url: URL;
  /** Pass to whatever performs the real connection — see this module's own doc comment. */
  lookup: LookupFunction;
}

/**
 * Validates `raw` is an allowed-protocol URL whose hostname resolves ONLY to public unicast
 * addresses, and returns a `lookup` function pinning every subsequent real connection to that
 * same validation (see the module doc comment for why re-validating on every call, not just
 * here, is what actually closes the TOCTOU). Throws on an invalid URL, disallowed protocol,
 * unresolvable host, or any resolved address outside the public unicast range.
 */
export async function assertPublicUrl(
  raw: string,
  allowedProtocols: ReadonlySet<string> = HTTP_PROTOCOLS,
): Promise<GuardedUrl> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`invalid URL: ${raw}`);
  }
  if (!allowedProtocols.has(url.protocol)) {
    throw new Error(`unsupported protocol "${url.protocol}"`);
  }

  // url.hostname retains the brackets for IPv6 literals (e.g. "[::1]"), but dns.lookup()
  // expects the bare address without them — pass a bracket-stripped copy through so IPv6
  // literals hit the same resolved-address range check as everything else, instead of
  // falling through to the generic "could not resolve host" error below.
  const lookupHost = url.hostname.replace(/^\[(.+)\]$/, '$1');

  const lookup = createSsrfSafeLookup();
  // Fail fast here with a specific, actionable error (bad host, private address, etc.) for the
  // common case, rather than only surfacing a generic connection failure once the caller
  // actually connects. `lookup`'s own re-validation on every subsequent call is what closes the
  // TOCTOU gap this initial check alone can't (see module doc comment).
  await new Promise<void>((resolve, reject) => {
    lookup(lookupHost, { all: true }, (err) => {
      if (err) {
        // A blocked-address rejection already has a specific, useful message (rejectNonUnicast)
        // — only a genuine DNS resolution failure gets the generic "could not resolve" wrapper.
        reject(
          err instanceof SsrfBlockedAddressError
            ? err
            : new Error(`could not resolve host "${url.hostname}"`),
        );
        return;
      }
      resolve();
    });
  });

  return { url, lookup };
}

/**
 * SSRF-guarded `fetch`, for the common case of "validate then immediately request." Deliberately
 * uses undici's OWN `fetch`/`Agent` rather than Node's global `fetch` — Node's built-in fetch is
 * backed by its own internally-bundled undici, and passing a dispatcher built from the separate
 * `undici` npm package into it is NOT reliably compatible (verified: throws `InvalidArgumentError:
 * invalid onError method` against this repo's pinned undici version — the two copies' internal
 * shapes have drifted). Using the npm package's fetch end-to-end with its own Agent sidesteps
 * that entirely.
 *
 * A fresh `Agent` is constructed per call rather than shared/pooled: these are periodic,
 * low-frequency requests (integration polls, one-off action steps), not a hot path, so the cost
 * of skipping connection reuse is negligible — and it avoids a pinned-IP Agent ever being reused
 * against a different host later. Not explicitly closed after the request: callers (e.g.
 * http-poll's readJsonCapped) may still be streaming the response body when this returns, and
 * closing the dispatcher out from under an in-progress stream read would abort it. Idle
 * keep-alive sockets close on undici's own default keepAliveTimeout shortly after use.
 */
export async function guardedFetch(
  raw: string,
  init?: UndiciRequestInit,
  allowedProtocols: ReadonlySet<string> = HTTP_PROTOCOLS,
): Promise<Response> {
  const { url, lookup } = await assertPublicUrl(raw, allowedProtocols);
  const dispatcher = new Agent({ connect: { lookup } });
  return undiciFetch(url, { ...init, dispatcher }) as unknown as Promise<Response>;
}
