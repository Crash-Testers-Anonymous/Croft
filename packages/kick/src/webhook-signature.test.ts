import { generateKeyPairSync, sign as signRaw } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { publicKey: publicKeyPem, privateKey: privateKeyPem } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
});

function signBody(messageId: string, timestamp: string, body: Buffer): string {
  const signedString = `${messageId}.${timestamp}.${body.toString('utf8')}`;
  return signRaw('RSA-SHA256', Buffer.from(signedString, 'utf8'), privateKeyPem).toString('base64');
}

const originalFetch = global.fetch;

beforeEach(() => {
  global.fetch = vi.fn(
    async () =>
      new Response(JSON.stringify({ data: { public_key: publicKeyPem } }), { status: 200 }),
  ) as unknown as typeof fetch;
});

afterEach(() => {
  global.fetch = originalFetch;
  vi.resetModules();
});

describe('extractWebhookHeaders', () => {
  it('reads the three kick-event-* headers', async () => {
    const { extractWebhookHeaders } = await import('./webhook-signature.js');
    const headers = extractWebhookHeaders({
      get: (name: string) =>
        ({
          'kick-event-message-id': 'm1',
          'kick-event-message-timestamp': 't1',
          'kick-event-signature': 's1',
        })[name] ?? null,
    });
    expect(headers).toEqual({ messageId: 'm1', timestamp: 't1', signature: 's1' });
  });
});

describe('verifyWebhookSignature', () => {
  it('accepts a correctly-signed delivery', async () => {
    const { verifyWebhookSignature } = await import('./webhook-signature.js');
    const body = Buffer.from(JSON.stringify({ hello: 'world' }));
    const signature = signBody('msg-1', '2026-01-01T00:00:00Z', body);
    const valid = await verifyWebhookSignature(body, {
      messageId: 'msg-1',
      timestamp: '2026-01-01T00:00:00Z',
      signature,
    });
    expect(valid).toBe(true);
  });

  it('rejects a tampered body', async () => {
    const { verifyWebhookSignature } = await import('./webhook-signature.js');
    const body = Buffer.from(JSON.stringify({ hello: 'world' }));
    const signature = signBody('msg-1', '2026-01-01T00:00:00Z', body);
    const tampered = Buffer.from(JSON.stringify({ hello: 'tampered' }));
    const valid = await verifyWebhookSignature(tampered, {
      messageId: 'msg-1',
      timestamp: '2026-01-01T00:00:00Z',
      signature,
    });
    expect(valid).toBe(false);
  });

  it('fails closed when a header is missing', async () => {
    const { verifyWebhookSignature } = await import('./webhook-signature.js');
    const valid = await verifyWebhookSignature(Buffer.from('{}'), {
      messageId: 'msg-1',
      timestamp: '2026-01-01T00:00:00Z',
    });
    expect(valid).toBe(false);
  });

  it('fails closed when the public key cannot be fetched', async () => {
    global.fetch = vi.fn(async () => new Response('', { status: 500 })) as unknown as typeof fetch;
    const { verifyWebhookSignature } = await import('./webhook-signature.js');
    const valid = await verifyWebhookSignature(Buffer.from('{}'), {
      messageId: 'msg-1',
      timestamp: '2026-01-01T00:00:00Z',
      signature: 'bm90LWEtcmVhbC1zaWc=',
    });
    expect(valid).toBe(false);
  });
});
