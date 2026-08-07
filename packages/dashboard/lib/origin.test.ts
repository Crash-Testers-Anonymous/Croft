/**
 * Coverage for lib/origin.ts's host-resolution logic — this exists specifically to fix a real bug
 * (trusting req.url's Docker-container-hostname origin broke the OAuth state-cookie round trip),
 * so the fallback chain (DASHBOARD_PUBLIC_URL > trusted X-Forwarded-Host > Host header > throw/
 * localhost fallback) and the TRUST_PROXY gate on X-Forwarded-* both need to be pinned exactly.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

function reqWithHeaders(headers: Record<string, string>, url = 'https://internal-host/callback') {
  return new Request(url, { headers });
}

describe('resolveOrigin', () => {
  beforeEach(() => {
    vi.resetModules();
  });

  afterEach(() => {
    delete process.env.DASHBOARD_PUBLIC_URL;
    delete process.env.DASHBOARD_TRUST_PROXY;
  });

  it('prefers DASHBOARD_PUBLIC_URL (trailing slash stripped) over any header', async () => {
    process.env.DASHBOARD_PUBLIC_URL = 'https://my-stream.example.com/';
    const { resolveOrigin } = await import('./origin');
    const req = reqWithHeaders({ host: 'container-abc123:3000' });
    expect(resolveOrigin(req)).toBe('https://my-stream.example.com');
  });

  it('falls back to the Host header + request protocol when DASHBOARD_PUBLIC_URL is unset', async () => {
    const { resolveOrigin } = await import('./origin');
    const req = reqWithHeaders({ host: 'dashboard.local:3000' }, 'https://internal/cb');
    expect(resolveOrigin(req)).toBe('https://dashboard.local:3000');
  });

  it('ignores X-Forwarded-Host/-Proto when DASHBOARD_TRUST_PROXY is not set (untrusted by default)', async () => {
    const { resolveOrigin } = await import('./origin');
    const req = reqWithHeaders(
      { host: 'real-host', 'x-forwarded-host': 'spoofed-host', 'x-forwarded-proto': 'http' },
      'https://internal/cb',
    );
    expect(resolveOrigin(req)).toBe('https://real-host');
  });

  it('trusts X-Forwarded-Host/-Proto when DASHBOARD_TRUST_PROXY=true', async () => {
    process.env.DASHBOARD_TRUST_PROXY = 'true';
    const { resolveOrigin } = await import('./origin');
    const req = reqWithHeaders(
      {
        host: 'internal-svc',
        'x-forwarded-host': 'public.example.com',
        'x-forwarded-proto': 'https',
      },
      'http://internal/cb',
    );
    expect(resolveOrigin(req)).toBe('https://public.example.com');
  });

  it('throws when there is no Host header and no DASHBOARD_PUBLIC_URL configured', async () => {
    const { resolveOrigin } = await import('./origin');
    const bareHeaders = { get: () => null } as unknown as Headers;
    const fakeReq = { url: 'https://internal/cb', headers: bareHeaders } as Request;
    expect(() => resolveOrigin(fakeReq)).toThrow(
      /Could not determine the dashboard's public origin/,
    );
  });
});

describe('resolveOriginFromRequestHeaders', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.doMock('next/headers', () => ({
      headers: vi.fn(),
    }));
  });

  afterEach(() => {
    vi.doUnmock('next/headers');
    delete process.env.DASHBOARD_PUBLIC_URL;
    delete process.env.DASHBOARD_TRUST_PROXY;
  });

  it('uses DASHBOARD_PUBLIC_URL when configured', async () => {
    process.env.DASHBOARD_PUBLIC_URL = 'https://my-stream.example.com';
    const { headers } = await import('next/headers');
    (headers as unknown as ReturnType<typeof vi.fn>).mockResolvedValue({ get: () => null });
    const { resolveOriginFromRequestHeaders } = await import('./origin');
    await expect(resolveOriginFromRequestHeaders()).resolves.toBe('https://my-stream.example.com');
  });

  it('falls back to localhost:3000 (soft failure) when there is no Host header at all', async () => {
    const { headers } = await import('next/headers');
    (headers as unknown as ReturnType<typeof vi.fn>).mockResolvedValue({ get: () => null });
    const { resolveOriginFromRequestHeaders } = await import('./origin');
    await expect(resolveOriginFromRequestHeaders()).resolves.toBe('http://localhost:3000');
  });

  it('reads the real Host header when present', async () => {
    const { headers } = await import('next/headers');
    (headers as unknown as ReturnType<typeof vi.fn>).mockResolvedValue({
      get: (name: string) => (name === 'host' ? 'dashboard.local' : null),
    });
    const { resolveOriginFromRequestHeaders } = await import('./origin');
    await expect(resolveOriginFromRequestHeaders()).resolves.toBe('http://dashboard.local');
  });
});
