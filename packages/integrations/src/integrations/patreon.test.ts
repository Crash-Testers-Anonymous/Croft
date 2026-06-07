import { createHmac } from 'node:crypto';
import type { Request } from 'express';
import { describe, expect, it } from 'vitest';
import { verifySignature } from './patreon.js';

const SECRET = 'patreon-webhook-secret';

function fakeReq(rawBody: string | undefined, signature: string | undefined): Request {
  return {
    header: (name: string) =>
      name.toLowerCase() === 'x-patreon-signature' ? signature : undefined,
    rawBody: rawBody === undefined ? undefined : Buffer.from(rawBody),
  } as unknown as Request;
}

function signOf(body: string, secret = SECRET): string {
  return createHmac('md5', secret).update(body).digest('hex');
}

describe('verifySignature (Patreon HMAC-MD5 webhook signature)', () => {
  it('accepts a correctly signed payload', () => {
    const body = JSON.stringify({ data: { attributes: {} } });
    const req = fakeReq(body, signOf(body));
    expect(verifySignature(req, SECRET)).toBe(true);
  });

  it('rejects a tampered payload (signature computed over a different body)', () => {
    const originalBody = JSON.stringify({ data: { attributes: { amount: 100 } } });
    const tamperedBody = JSON.stringify({ data: { attributes: { amount: 100000 } } });
    // Signature was computed for originalBody but the request now carries tamperedBody.
    const req = fakeReq(tamperedBody, signOf(originalBody));
    expect(verifySignature(req, SECRET)).toBe(false);
  });

  it('rejects when signed with the wrong secret', () => {
    const body = JSON.stringify({ data: { attributes: {} } });
    const req = fakeReq(body, signOf(body, 'wrong-secret'));
    expect(verifySignature(req, SECRET)).toBe(false);
  });

  it('rejects a missing signature header', () => {
    const body = JSON.stringify({ data: { attributes: {} } });
    const req = fakeReq(body, undefined);
    expect(verifySignature(req, SECRET)).toBe(false);
  });

  it('rejects a malformed (non-hex-matching) signature header', () => {
    const body = JSON.stringify({ data: { attributes: {} } });
    const req = fakeReq(body, 'not-a-valid-signature');
    expect(verifySignature(req, SECRET)).toBe(false);
  });

  it('rejects when there is no raw body captured at all', () => {
    const req = fakeReq(undefined, signOf('anything'));
    expect(verifySignature(req, SECRET)).toBe(false);
  });
});
