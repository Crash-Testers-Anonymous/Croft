import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('node:dns/promises', () => ({
  lookup: vi.fn(),
}));

import { lookup } from 'node:dns/promises';
import { assertPublicUrl } from './net-guard.js';

const mockedLookup = vi.mocked(lookup);

describe('assertPublicUrl', () => {
  afterEach(() => {
    mockedLookup.mockReset();
  });

  it('rejects an unparseable URL', async () => {
    await expect(assertPublicUrl('not a url')).rejects.toThrow(/invalid URL/);
  });

  it('rejects unsupported protocols', async () => {
    await expect(assertPublicUrl('ftp://example.com')).rejects.toThrow(/unsupported protocol/);
  });

  it('accepts the http/https/ws/wss protocols this integration surface allows', async () => {
    mockedLookup.mockResolvedValue({ address: '93.184.216.34', family: 4 });
    await expect(assertPublicUrl('http://example.com')).resolves.toBeUndefined();
    await expect(assertPublicUrl('https://example.com')).resolves.toBeUndefined();
    await expect(assertPublicUrl('ws://example.com')).resolves.toBeUndefined();
    await expect(assertPublicUrl('wss://example.com')).resolves.toBeUndefined();
  });

  it('rejects when the hostname fails to resolve', async () => {
    mockedLookup.mockRejectedValue(new Error('ENOTFOUND'));
    await expect(assertPublicUrl('http://does-not-exist.invalid')).rejects.toThrow(
      /could not resolve host/,
    );
  });

  it('rejects a hostname that resolves to a private/internal address (checked at request time, not save time, to catch DNS rebinding)', async () => {
    mockedLookup.mockResolvedValue({ address: '169.254.169.254', family: 4 });
    await expect(assertPublicUrl('http://metadata.rebinding.example')).rejects.toThrow(
      /refusing to connect/,
    );
  });

  it('rejects loopback, RFC1918, and link-local resolved addresses', async () => {
    for (const address of ['127.0.0.1', '10.0.0.5', '172.16.0.1', '192.168.1.1', '169.254.1.1']) {
      mockedLookup.mockResolvedValue({ address, family: 4 });
      await expect(assertPublicUrl('http://internal.example')).rejects.toThrow(
        /refusing to connect/,
      );
    }
  });

  it('accepts a hostname that resolves to a normal public address', async () => {
    mockedLookup.mockResolvedValue({ address: '8.8.8.8', family: 4 });
    await expect(assertPublicUrl('http://public.example')).resolves.toBeUndefined();
  });
});
