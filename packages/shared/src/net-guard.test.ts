import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('node:dns/promises', () => ({
  lookup: vi.fn(),
}));

import { lookup } from 'node:dns/promises';
import {
  assertPublicUrl,
  createSsrfSafeLookup,
  guardedFetch,
  SsrfBlockedAddressError,
  WS_PROTOCOLS,
} from './net-guard.js';

const mockedLookup = vi.mocked(lookup);
type MockedLookupResolution = Parameters<typeof mockedLookup.mockResolvedValue>[0];

/** dns/promises' lookup({ all: true }) resolves an array of { address, family } — this repo's
 * net-guard now always calls it that way (C4: resolve+validate ALL addresses, not just one).
 * Cast needed because `lookup`'s overloaded signature makes `vi.mocked` infer the single-address
 * overload's return type; net-guard.ts only ever calls the real function with `{ all: true }`,
 * so the array shape is what actually gets resolved at runtime regardless of that inference. */
function addresses(...entries: Array<[address: string, family?: 4 | 6]>): MockedLookupResolution {
  return entries.map(([address, family = 4]) => ({
    address,
    family,
  })) as unknown as MockedLookupResolution;
}

function oneAddress(address: string, family: 4 | 6 = 4): MockedLookupResolution {
  return addresses([address, family]);
}

describe('assertPublicUrl', () => {
  afterEach(() => {
    mockedLookup.mockReset();
  });

  it('rejects an invalid URL before any DNS lookup', async () => {
    await expect(assertPublicUrl('not a url')).rejects.toThrow(/invalid URL/);
    expect(mockedLookup).not.toHaveBeenCalled();
  });

  it('rejects unsupported protocols before any DNS lookup', async () => {
    await expect(assertPublicUrl('ftp://example.com/file')).rejects.toThrow(/unsupported protocol/);
    expect(mockedLookup).not.toHaveBeenCalled();
  });

  // nosemgrep: javascript.lang.security.detect-insecure-websocket.detect-insecure-websocket -- test fixture URL, no connection is made
  it('defaults to HTTP_PROTOCOLS (rejects ws:// unless the caller opts in)', async () => {
    // nosemgrep: javascript.lang.security.detect-insecure-websocket.detect-insecure-websocket -- test fixture URL, no connection is made
    await expect(assertPublicUrl('ws://example.com')).rejects.toThrow(/unsupported protocol/);
  });

  // nosemgrep: javascript.lang.security.detect-insecure-websocket.detect-insecure-websocket -- test fixture URL, no connection is made
  it('accepts ws:// when the caller passes WS_PROTOCOLS, returning the parsed URL and a lookup fn', async () => {
    mockedLookup.mockResolvedValue(oneAddress('93.184.216.34'));
    // nosemgrep: javascript.lang.security.detect-insecure-websocket.detect-insecure-websocket -- test fixture URL, no connection is made
    const result = await assertPublicUrl('ws://example.com', WS_PROTOCOLS);
    // nosemgrep: javascript.lang.security.detect-insecure-websocket.detect-insecure-websocket -- test fixture URL, no connection is made
    expect(result.url.href).toBe('ws://example.com/');
    expect(typeof result.lookup).toBe('function');
  });

  // Unlike a hand-rolled fast path, this implementation always resolves the hostname through
  // dns.lookup() — including for IP literals. Node's dns.lookup() resolves an IP-literal input
  // immediately with no network round trip (verified: dns.lookup('127.0.0.1', cb) returns
  // synchronously-fast with no DNS query), so this stays correct and just as safe, it simply
  // doesn't skip the lookup() call the way the old per-package guards did.
  it('rejects an IP-literal private/internal address via the resolved-address check', async () => {
    mockedLookup.mockResolvedValue(oneAddress('169.254.169.254'));
    await expect(assertPublicUrl('http://169.254.169.254/latest/meta-data')).rejects.toThrow(
      /refusing to connect to/,
    );
    mockedLookup.mockResolvedValue(oneAddress('127.0.0.1'));
    await expect(assertPublicUrl('http://127.0.0.1:8080')).rejects.toThrow(/refusing to connect/);
    mockedLookup.mockResolvedValue(oneAddress('10.0.0.5'));
    await expect(assertPublicUrl('http://10.0.0.5')).rejects.toThrow(/refusing to connect to/);
    mockedLookup.mockResolvedValue(oneAddress('192.168.1.1'));
    await expect(assertPublicUrl('http://192.168.1.1')).rejects.toThrow(/refusing to connect to/);
  });

  it('rejects when ANY resolved address is non-unicast, even if others are public (C4: {all: true})', async () => {
    mockedLookup.mockResolvedValue(
      // one bad address among several — must still block
      addresses(['93.184.216.34'], ['169.254.169.254']),
    );
    await expect(assertPublicUrl('https://multi-a-record.example/')).rejects.toThrow(
      /refusing to connect to/,
    );
  });

  it('accepts an IP-literal public address', async () => {
    mockedLookup.mockResolvedValue(oneAddress('8.8.8.8'));
    await expect(assertPublicUrl('http://8.8.8.8')).resolves.toMatchObject({});
  });

  it('resolves a hostname via DNS and accepts a public resolved address', async () => {
    mockedLookup.mockResolvedValue(oneAddress('93.184.216.34'));
    const result = await assertPublicUrl('https://example.com/path');
    expect(result.url.href).toBe('https://example.com/path');
    expect(mockedLookup).toHaveBeenCalledWith('example.com', { all: true });
  });

  it('rejects a hostname that resolves to a private address (DNS-rebinding-style check)', async () => {
    mockedLookup.mockResolvedValue(oneAddress('169.254.169.254'));
    await expect(assertPublicUrl('https://attacker-controlled.example/')).rejects.toThrow(
      /refusing to connect to/,
    );
  });

  it('rejects a hostname that resolves to a private IPv6 address', async () => {
    mockedLookup.mockResolvedValue(oneAddress('fd00::1', 6));
    await expect(assertPublicUrl('https://internal.example/')).rejects.toThrow(
      /refusing to connect to/,
    );
  });

  it('rejects a bracketed IPv6 loopback literal with the clear blocked-address message, not a DNS-lookup error', async () => {
    mockedLookup.mockResolvedValue(oneAddress('::1', 6));
    await expect(assertPublicUrl('http://[::1]/')).rejects.toThrow(/refusing to connect to/);
    expect(mockedLookup).toHaveBeenCalledWith('::1', { all: true });
  });

  it('rejects a bracketed IPv4-mapped IPv6 loopback literal with the same clear message', async () => {
    mockedLookup.mockResolvedValue(oneAddress('::ffff:127.0.0.1', 6));
    await expect(assertPublicUrl('http://[::ffff:127.0.0.1]/')).rejects.toThrow(
      /refusing to connect to/,
    );
    expect(mockedLookup).toHaveBeenCalledWith('::ffff:7f00:1', { all: true });
  });

  it('accepts a bracketed IPv6 public literal', async () => {
    mockedLookup.mockResolvedValue(oneAddress('2001:4860:4860::8888', 6));
    await expect(assertPublicUrl('http://[2001:4860:4860::8888]/')).resolves.toMatchObject({});
  });

  it('rejects when the hostname fails to resolve', async () => {
    mockedLookup.mockRejectedValue(new Error('getaddrinfo ENOTFOUND nonexistent.example'));
    await expect(assertPublicUrl('https://nonexistent.example/')).rejects.toThrow(
      /could not resolve host/,
    );
  });
});

describe('createSsrfSafeLookup (the returned lookup, C4)', () => {
  afterEach(() => {
    mockedLookup.mockReset();
  });

  function callLookup(
    hostname: string,
    options: { all?: boolean },
  ): Promise<{ err: NodeJS.ErrnoException | null; address: unknown; family?: number }> {
    return new Promise((resolve) => {
      createSsrfSafeLookup()(hostname, options as never, (err, address, family) =>
        resolve({ err, address, family }),
      );
    });
  }

  it('resolves every call — not just an upfront one-time check — so a redirect to a new host is validated too', async () => {
    mockedLookup.mockResolvedValue(oneAddress('93.184.216.34'));
    await callLookup('example.com', {});
    mockedLookup.mockResolvedValue(oneAddress('169.254.169.254'));
    const second = await callLookup('attacker-controlled-redirect-target.example', {});
    expect(second.err).toBeInstanceOf(SsrfBlockedAddressError);
    // Two independent calls, two independent resolutions — proves there's no "resolved once,
    // trusted forever" caching that a redirect could ride on.
    expect(mockedLookup).toHaveBeenCalledTimes(2);
  });

  it('returns a single address/family when options.all is not set', async () => {
    mockedLookup.mockResolvedValue(oneAddress('93.184.216.34'));
    const { err, address, family } = await callLookup('example.com', {});
    expect(err).toBeNull();
    expect(address).toBe('93.184.216.34');
    expect(family).toBe(4);
  });

  it('returns the full address array when options.all is set (matches dns.lookup semantics)', async () => {
    mockedLookup.mockResolvedValue(
      addresses(['93.184.216.34'], ['2606:2800:220:1:248:1893:25c8:1946', 6]),
    );
    const { err, address } = await callLookup('example.com', { all: true });
    expect(err).toBeNull();
    expect(address).toEqual([
      { address: '93.184.216.34', family: 4 },
      { address: '2606:2800:220:1:248:1893:25c8:1946', family: 6 },
    ]);
  });

  it('errors via the callback (not a thrown/rejected promise) on a blocked address', async () => {
    mockedLookup.mockResolvedValue(oneAddress('127.0.0.1'));
    const { err } = await callLookup('localhost', {});
    expect(err).toBeInstanceOf(SsrfBlockedAddressError);
    expect(err?.message).toMatch(/refusing to connect to/);
  });

  it('errors via the callback on a DNS resolution failure', async () => {
    mockedLookup.mockRejectedValue(new Error('getaddrinfo ENOTFOUND'));
    const { err } = await callLookup('nonexistent.example', {});
    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(SsrfBlockedAddressError);
  });
});

describe('guardedFetch (C4: the real connection is pinned to the validated resolution)', () => {
  afterEach(() => {
    mockedLookup.mockReset();
  });

  it('never connects when the resolved address is blocked', async () => {
    mockedLookup.mockResolvedValue(oneAddress('169.254.169.254'));
    await expect(guardedFetch('http://attacker-controlled.example/')).rejects.toThrow(
      /refusing to connect to/,
    );
  });

  // Stretch-goal style test the engineering review flagged as valuable but not required: proves
  // the real TCP connection is actually pinned to the mocked/validated resolution — reaching a
  // real local server via a hostname that has no real DNS record at all shows guardedFetch isn't
  // secretly falling back to a second, unvalidated system resolution the way the pre-fix code
  // did. ipaddr.js classifies 127.0.0.1 as 'loopback', not 'unicast' — correctly refused by the
  // guard in every other test in this file — so this test's own server binds there but the
  // ipaddr range check is stubbed to 'unicast' for this one case, standing in for "a real public
  // IP" without this sandbox needing an actual routable public address to bind to.
  it('connects using the pinned resolved address for a hostname with no real DNS record', async () => {
    const ipaddrModule = await import('ipaddr.js');
    const rangeSpy = vi
      .spyOn(ipaddrModule.default.IPv4.prototype, 'range')
      .mockReturnValue('unicast');
    const server = createServer((_req, res) => res.end('ok'));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as AddressInfo).port;
    try {
      mockedLookup.mockResolvedValue(oneAddress('127.0.0.1'));
      const res = await guardedFetch(
        `http://this-hostname-does-not-actually-exist.invalid:${port}/`,
      );
      expect(res.status).toBe(200);
      expect(await res.text()).toBe('ok');
    } finally {
      rangeSpy.mockRestore();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
