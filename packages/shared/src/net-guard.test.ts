import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('node:dns/promises', () => ({
  lookup: vi.fn(),
}));

import { lookup } from 'node:dns/promises';
import { assertPublicUrl, WS_PROTOCOLS } from './net-guard.js';

const mockedLookup = vi.mocked(lookup);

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

  it('defaults to HTTP_PROTOCOLS (rejects ws:// unless the caller opts in)', async () => {
    await expect(assertPublicUrl('ws://example.com')).rejects.toThrow(/unsupported protocol/);
  });

  it('accepts ws:// when the caller passes WS_PROTOCOLS', async () => {
    mockedLookup.mockResolvedValue({ address: '93.184.216.34', family: 4 });
    await expect(assertPublicUrl('ws://example.com', WS_PROTOCOLS)).resolves.toBeUndefined();
  });

  // Unlike a hand-rolled fast path, this implementation always resolves the hostname through
  // dns.lookup() — including for IP literals. Node's dns.lookup() resolves an IP-literal input
  // immediately with no network round trip (verified: dns.lookup('127.0.0.1', cb) returns
  // synchronously-fast with no DNS query), so this stays correct and just as safe, it simply
  // doesn't skip the lookup() call the way the old per-package guards did.
  it('rejects an IP-literal private/internal address via the resolved-address check', async () => {
    mockedLookup.mockResolvedValue({ address: '169.254.169.254', family: 4 });
    await expect(assertPublicUrl('http://169.254.169.254/latest/meta-data')).rejects.toThrow(
      /refusing to connect to/,
    );
    mockedLookup.mockResolvedValue({ address: '127.0.0.1', family: 4 });
    await expect(assertPublicUrl('http://127.0.0.1:8080')).rejects.toThrow(/refusing to connect/);
    mockedLookup.mockResolvedValue({ address: '10.0.0.5', family: 4 });
    await expect(assertPublicUrl('http://10.0.0.5')).rejects.toThrow(/refusing to connect to/);
    mockedLookup.mockResolvedValue({ address: '192.168.1.1', family: 4 });
    await expect(assertPublicUrl('http://192.168.1.1')).rejects.toThrow(/refusing to connect to/);
  });

  it('accepts an IP-literal public address', async () => {
    mockedLookup.mockResolvedValue({ address: '8.8.8.8', family: 4 });
    await expect(assertPublicUrl('http://8.8.8.8')).resolves.toBeUndefined();
  });

  it('resolves a hostname via DNS and accepts a public resolved address', async () => {
    mockedLookup.mockResolvedValue({ address: '93.184.216.34', family: 4 });
    await expect(assertPublicUrl('https://example.com/path')).resolves.toBeUndefined();
    expect(mockedLookup).toHaveBeenCalledWith('example.com');
  });

  it('rejects a hostname that resolves to a private address (DNS-rebinding-style check)', async () => {
    mockedLookup.mockResolvedValue({ address: '169.254.169.254', family: 4 });
    await expect(assertPublicUrl('https://attacker-controlled.example/')).rejects.toThrow(
      /refusing to connect to/,
    );
  });

  it('rejects a hostname that resolves to a private IPv6 address', async () => {
    mockedLookup.mockResolvedValue({ address: 'fd00::1', family: 6 });
    await expect(assertPublicUrl('https://internal.example/')).rejects.toThrow(
      /refusing to connect to/,
    );
  });

  it('rejects a bracketed IPv6 loopback literal with the clear blocked-address message, not a DNS-lookup error', async () => {
    mockedLookup.mockResolvedValue({ address: '::1', family: 6 });
    await expect(assertPublicUrl('http://[::1]/')).rejects.toThrow(/refusing to connect to/);
    expect(mockedLookup).toHaveBeenCalledWith('::1');
  });

  it('rejects a bracketed IPv4-mapped IPv6 loopback literal with the same clear message', async () => {
    mockedLookup.mockResolvedValue({ address: '::ffff:127.0.0.1', family: 6 });
    await expect(assertPublicUrl('http://[::ffff:127.0.0.1]/')).rejects.toThrow(
      /refusing to connect to/,
    );
    expect(mockedLookup).toHaveBeenCalledWith('::ffff:7f00:1');
  });

  it('accepts a bracketed IPv6 public literal', async () => {
    mockedLookup.mockResolvedValue({ address: '2001:4860:4860::8888', family: 6 });
    await expect(assertPublicUrl('http://[2001:4860:4860::8888]/')).resolves.toBeUndefined();
  });

  it('rejects when the hostname fails to resolve', async () => {
    mockedLookup.mockRejectedValue(new Error('getaddrinfo ENOTFOUND nonexistent.example'));
    await expect(assertPublicUrl('https://nonexistent.example/')).rejects.toThrow(
      /could not resolve host/,
    );
  });
});
