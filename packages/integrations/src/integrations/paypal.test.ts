import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { donorName, verifyWithPaypal } from './paypal.js';

describe('verifyWithPaypal (PayPal IPN round-trip verification)', () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    global.fetch = vi.fn();
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('accepts when PayPal echoes back the literal string VERIFIED', async () => {
    vi.mocked(global.fetch).mockResolvedValue(new Response('VERIFIED', { status: 200 }));
    await expect(verifyWithPaypal('txn_id=123&payment_status=Completed', false)).resolves.toBe(
      true,
    );
  });

  it('rejects when PayPal echoes back INVALID', async () => {
    vi.mocked(global.fetch).mockResolvedValue(new Response('INVALID', { status: 200 }));
    await expect(verifyWithPaypal('txn_id=123', false)).resolves.toBe(false);
  });

  it('rejects on a non-2xx response from PayPal', async () => {
    vi.mocked(global.fetch).mockResolvedValue(new Response('', { status: 500 }));
    await expect(verifyWithPaypal('txn_id=123', false)).resolves.toBe(false);
  });

  it('fails closed when the verification request itself throws (network error, timeout)', async () => {
    vi.mocked(global.fetch).mockRejectedValue(new Error('network unreachable'));
    await expect(verifyWithPaypal('txn_id=123', false)).resolves.toBe(false);
  });

  it('posts to the sandbox endpoint when sandbox mode is on', async () => {
    vi.mocked(global.fetch).mockResolvedValue(new Response('VERIFIED', { status: 200 }));
    await verifyWithPaypal('txn_id=123', true);
    const [url] = vi.mocked(global.fetch).mock.calls[0];
    expect(String(url)).toContain('sandbox');
  });

  it('posts to the live endpoint when sandbox mode is off', async () => {
    vi.mocked(global.fetch).mockResolvedValue(new Response('VERIFIED', { status: 200 }));
    await verifyWithPaypal('txn_id=123', false);
    const [url] = vi.mocked(global.fetch).mock.calls[0];
    expect(String(url)).not.toContain('sandbox');
  });

  it('prepends cmd=_notify-validate to the exact original payload', async () => {
    vi.mocked(global.fetch).mockResolvedValue(new Response('VERIFIED', { status: 200 }));
    await verifyWithPaypal('txn_id=123&mc_gross=5.00', false);
    const [, init] = vi.mocked(global.fetch).mock.calls[0];
    expect(init?.body).toBe('cmd=_notify-validate&txn_id=123&mc_gross=5.00');
  });
});

describe('donorName', () => {
  it('never uses a full legal name', () => {
    expect(donorName('Ada Maria', {})).toBe('Ada');
    expect(donorName('Ada', { anonymous: true })).toBe('Anonymous');
    expect(donorName(undefined, {})).toBe('Anonymous');
  });
});
