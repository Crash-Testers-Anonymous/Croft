import { randomBytes } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { decryptSecret, encryptSecret } from './crypto.js';

const VALID_KEY = randomBytes(32).toString('base64');

describe('crypto (AES-256-GCM secret encryption)', () => {
  let originalKey: string | undefined;

  beforeEach(() => {
    originalKey = process.env.SECRETS_KEY;
    process.env.SECRETS_KEY = VALID_KEY;
  });

  afterEach(() => {
    if (originalKey === undefined) {
      delete process.env.SECRETS_KEY;
    } else {
      process.env.SECRETS_KEY = originalKey;
    }
  });

  it('round-trips plaintext through encrypt then decrypt', () => {
    const plaintext = 'super-secret-oauth-token-abc123';
    const encrypted = encryptSecret(plaintext);
    expect(decryptSecret(encrypted)).toBe(plaintext);
  });

  it('round-trips empty string', () => {
    const encrypted = encryptSecret('');
    expect(decryptSecret(encrypted)).toBe('');
  });

  it('round-trips unicode/multi-byte content', () => {
    const plaintext = '🔑 clé secrète 日本語';
    const encrypted = encryptSecret(plaintext);
    expect(decryptSecret(encrypted)).toBe(plaintext);
  });

  it('produces a different ciphertext (and IV) on each call for the same plaintext', () => {
    const plaintext = 'same-value';
    const a = encryptSecret(plaintext);
    const b = encryptSecret(plaintext);
    expect(a).not.toBe(b);
    // IV is the first `:`-delimited segment — must differ per call or GCM's confidentiality
    // guarantee breaks (IV reuse under the same key is catastrophic for GCM).
    expect(a.split(':')[0]).not.toBe(b.split(':')[0]);
  });

  it('produces the documented `<iv>:<authTag>:<ciphertext>` shape, all base64', () => {
    const encrypted = encryptSecret('value');
    const parts = encrypted.split(':');
    expect(parts).toHaveLength(3);
    for (const part of parts) {
      expect(() => Buffer.from(part, 'base64')).not.toThrow();
      expect(Buffer.from(part, 'base64').toString('base64')).toBe(part);
    }
  });

  it('throws when SECRETS_KEY is not set', () => {
    delete process.env.SECRETS_KEY;
    expect(() => encryptSecret('value')).toThrow(/SECRETS_KEY is not set/);
  });

  it('throws when SECRETS_KEY does not decode to 32 bytes', () => {
    process.env.SECRETS_KEY = Buffer.from('too-short').toString('base64');
    expect(() => encryptSecret('value')).toThrow(/must decode to exactly 32 bytes/);
  });

  it('rejects a tampered ciphertext (authenticity check via GCM auth tag)', () => {
    const encrypted = encryptSecret('do-not-tamper');
    const [iv, authTag, ciphertext] = encrypted.split(':');
    const tamperedBuf = Buffer.from(ciphertext, 'base64');
    tamperedBuf[0] = (tamperedBuf[0] ?? 0) ^ 0xff;
    const tampered = `${iv}:${authTag}:${tamperedBuf.toString('base64')}`;
    expect(() => decryptSecret(tampered)).toThrow();
  });

  it('rejects a tampered auth tag', () => {
    const encrypted = encryptSecret('do-not-tamper');
    const [iv, authTag, ciphertext] = encrypted.split(':');
    const tamperedTag = Buffer.from(authTag, 'base64');
    tamperedTag[0] = (tamperedTag[0] ?? 0) ^ 0xff;
    const tampered = `${iv}:${tamperedTag.toString('base64')}:${ciphertext}`;
    expect(() => decryptSecret(tampered)).toThrow();
  });

  it('fails to decrypt with the wrong key', () => {
    const encrypted = encryptSecret('secret-for-key-a');
    process.env.SECRETS_KEY = randomBytes(32).toString('base64');
    expect(() => decryptSecret(encrypted)).toThrow();
  });

  it('rejects a malformed encrypted value missing segments', () => {
    expect(() => decryptSecret('only-one-segment')).toThrow(/Malformed encrypted value/);
    expect(() => decryptSecret('two:segments')).toThrow(/Malformed encrypted value/);
    expect(() => decryptSecret('')).toThrow(/Malformed encrypted value/);
  });

  it('rejects an encrypted value with a missing final segment (only 2 segments)', () => {
    expect(() => decryptSecret('a:b')).toThrow(/Malformed encrypted value/);
  });
});
