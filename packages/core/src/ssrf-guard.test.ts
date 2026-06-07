import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('node:dns/promises', () => ({
  lookup: vi.fn(),
}));

import { lookup } from 'node:dns/promises';
import { assertPublicHttpUrl } from './ssrf-guard.js';

const mockedLookup = vi.mocked(lookup);

describe('assertPublicHttpUrl', () => {
  afterEach(() => {
    mockedLookup.mockReset();
  });

  it('rejects unsupported protocols before any DNS lookup', async () => {
    await expect(assertPublicHttpUrl('ftp://example.com/file')).rejects.toThrow(
      /unsupported protocol/,
    );
    expect(mockedLookup).not.toHaveBeenCalled();
  });

  it('rejects IP-literal private/internal addresses without a DNS lookup', async () => {
    await expect(assertPublicHttpUrl('http://169.254.169.254/latest/meta-data')).rejects.toThrow(
      /private\/internal address/,
    );
    await expect(assertPublicHttpUrl('http://127.0.0.1:8080')).rejects.toThrow(
      /private\/internal address/,
    );
    await expect(assertPublicHttpUrl('http://10.0.0.5')).rejects.toThrow(
      /private\/internal address/,
    );
    await expect(assertPublicHttpUrl('http://192.168.1.1')).rejects.toThrow(
      /private\/internal address/,
    );
    expect(mockedLookup).not.toHaveBeenCalled();
  });

  // NOTE: `new URL(...)`.hostname for an IPv6 host keeps its brackets (e.g. "[::1]"), which
  // `node:net`'s `isIP()` does not recognize as a literal — so these fall through to the DNS
  // lookup branch instead of the fast literal-IP path. They still fail closed (dns.lookup on a
  // bracketed hostname always errors), just not with the "private/internal address" message the
  // resolved-hostname and plain-IPv4-literal paths produce. Documented here rather than silently
  // asserted as "handled the same way" — see the report for this being flagged as a rough edge.
  it('rejects a bracketed IPv6 literal, but via a DNS-lookup failure rather than the private-address check', async () => {
    mockedLookup.mockRejectedValue(Object.assign(new Error('getaddrinfo ENOTFOUND [::1]'), {}));
    await expect(assertPublicHttpUrl('http://[::1]')).rejects.toThrow();
    expect(mockedLookup).toHaveBeenCalledWith('[::1]');
  });

  it('accepts an IP-literal public address without a DNS lookup', async () => {
    await expect(assertPublicHttpUrl('http://8.8.8.8')).resolves.toBeUndefined();
    expect(mockedLookup).not.toHaveBeenCalled();
  });

  it('resolves a hostname via DNS and accepts a public resolved address', async () => {
    mockedLookup.mockResolvedValue({ address: '93.184.216.34', family: 4 });
    await expect(assertPublicHttpUrl('https://example.com/path')).resolves.toBeUndefined();
    expect(mockedLookup).toHaveBeenCalledWith('example.com');
  });

  it('rejects a hostname that resolves to a private address (DNS-rebinding-style check)', async () => {
    mockedLookup.mockResolvedValue({ address: '169.254.169.254', family: 4 });
    await expect(assertPublicHttpUrl('https://attacker-controlled.example/')).rejects.toThrow(
      /private\/internal address/,
    );
  });

  it('rejects a hostname that resolves to a private IPv6 address', async () => {
    mockedLookup.mockResolvedValue({ address: 'fd00::1', family: 6 });
    await expect(assertPublicHttpUrl('https://internal.example/')).rejects.toThrow(
      /private\/internal address/,
    );
  });
});
