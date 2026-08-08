import { describe, expect, it, vi } from 'vitest';
import { JSON_API_CSP, securityHeaders } from './security-headers.js';

function fakeRes() {
  const headers = new Map<string, string>();
  const removed: string[] = [];
  return {
    headers,
    removed,
    setHeader(name: string, value: string) {
      headers.set(name, value);
    },
    removeHeader(name: string) {
      removed.push(name);
      headers.delete(name);
    },
  };
}

describe('securityHeaders', () => {
  it('removes X-Powered-By and sets the baseline headers', () => {
    const res = fakeRes();
    let called = false;
    securityHeaders()(undefined, res, () => {
      called = true;
    });
    expect(called).toBe(true);
    expect(res.removed).toContain('X-Powered-By');
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(res.headers.get('Referrer-Policy')).toBe('no-referrer');
  });

  it('defaults X-Frame-Options to DENY', () => {
    const res = fakeRes();
    securityHeaders()(undefined, res, () => {});
    expect(res.headers.get('X-Frame-Options')).toBe('DENY');
  });

  it('omits X-Frame-Options when frameOptions is false', () => {
    const res = fakeRes();
    securityHeaders({ frameOptions: false })(undefined, res, () => {});
    expect(res.headers.has('X-Frame-Options')).toBe(false);
  });

  it('allows a custom X-Frame-Options value', () => {
    const res = fakeRes();
    securityHeaders({ frameOptions: 'SAMEORIGIN' })(undefined, res, () => {});
    expect(res.headers.get('X-Frame-Options')).toBe('SAMEORIGIN');
  });

  it('does not set Content-Security-Policy when omitted', () => {
    const res = fakeRes();
    securityHeaders()(undefined, res, () => {});
    expect(res.headers.has('Content-Security-Policy')).toBe(false);
  });

  it('sets the given Content-Security-Policy', () => {
    const res = fakeRes();
    securityHeaders({ contentSecurityPolicy: JSON_API_CSP })(undefined, res, () => {});
    expect(res.headers.get('Content-Security-Policy')).toBe("default-src 'none'");
  });

  it('always calls next(), even with every option set', () => {
    const res = fakeRes();
    const next = vi.fn();
    securityHeaders({ contentSecurityPolicy: JSON_API_CSP, frameOptions: 'SAMEORIGIN' })(
      undefined,
      res,
      next,
    );
    expect(next).toHaveBeenCalledTimes(1);
  });
});
