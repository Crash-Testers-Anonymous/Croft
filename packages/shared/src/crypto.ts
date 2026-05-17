/**
 * AES-256-GCM helpers for every credential column: platform_accounts tokens
 * and BYO OAuth client id/secret, integrations.config secrets. Key comes
 * from SECRETS_KEY (base64, 32 bytes) — generate with `openssl rand -base64 32`.
 * Never log the key or plaintext values.
 */
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH = 12;

function loadKey(): Buffer {
  const raw = process.env.SECRETS_KEY;
  if (!raw) {
    throw new Error(
      'SECRETS_KEY is not set. Generate one with `openssl rand -base64 32` and set it in .env.',
    );
  }
  const key = Buffer.from(raw, 'base64');
  if (key.length !== 32) {
    throw new Error('SECRETS_KEY must decode to exactly 32 bytes (AES-256).');
  }
  return key;
}

/** Returns `<iv>:<authTag>:<ciphertext>`, all base64, joined with `:`. */
export function encryptSecret(plaintext: string): string {
  const key = loadKey();
  const iv = randomBytes(IV_LENGTH);
  const cipher = createCipheriv(ALGORITHM, key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return [iv, authTag, ciphertext].map((b) => b.toString('base64')).join(':');
}

export function decryptSecret(encrypted: string): string {
  const key = loadKey();
  const [ivB64, authTagB64, ciphertextB64] = encrypted.split(':');
  if (!ivB64 || !authTagB64 || !ciphertextB64) {
    throw new Error('Malformed encrypted value — expected `<iv>:<authTag>:<ciphertext>`.');
  }
  const decipher = createDecipheriv(ALGORITHM, key, Buffer.from(ivB64, 'base64'));
  decipher.setAuthTag(Buffer.from(authTagB64, 'base64'));
  const plaintext = Buffer.concat([
    decipher.update(Buffer.from(ciphertextB64, 'base64')),
    decipher.final(),
  ]);
  return plaintext.toString('utf8');
}
