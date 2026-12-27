/**
 * What this service may say about a viewer. A donor without an account is known by e-mail
 * (`paypal:<email>`), so a stored user id never leaves here.
 */
import { createHmac, randomBytes } from 'node:crypto';
import { publicName } from '@streamtool/shared';
import { config } from './config.js';

const EMAIL = /[^\s@:<>"'(),;]+@[^\s@:<>"'(),;]+\.[^\s@:<>"'(),;]+/g;
const key = config.sessionSecret ?? randomBytes(32).toString('hex');

/** The same viewer always gets the same id. Keyed, so that nobody can find out whose it is by
 * hashing e-mail addresses or account numbers. */
export const publicId = (platform: string, userId: string): string =>
  createHmac('sha256', key).update(`viewer-id:${platform}:${userId}`).digest('hex').slice(0, 16);

export interface StoredViewer {
  platform: string;
  userId: string;
  username: string;
}

export function publicViewer({ platform, userId, username }: StoredViewer) {
  const name = publicName(platform, username);
  return {
    platform,
    id: publicId(platform, userId),
    username: !name || name === userId || name.includes('@') ? 'Anonymous' : name,
  };
}

/** Express' `json replacer`: a last check on every JSON answer of this service. */
export const withoutEmails = (_key: string, value: unknown): unknown =>
  typeof value === 'string' ? value.replace(EMAIL, '[hidden]') : value;
