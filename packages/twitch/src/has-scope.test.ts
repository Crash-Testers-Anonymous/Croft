import { type Database, hasTwitchScope } from '@streamtool/db';
import { describe, expect, it } from 'vitest';

const dbWith = (rows: { role: string; scopes: string[] | null; connectedAt: Date | null }[]) =>
  ({ select: () => ({ from: () => ({ where: async () => rows }) }) }) as unknown as Database;

const row = (role: string, scopes: string[] | null) => ({ role, scopes, connectedAt: new Date() });

describe('hasTwitchScope', () => {
  it('is false when not connected or not read yet', async () => {
    expect(await hasTwitchScope(dbWith([]), 'bits:read')).toBe(false);
    expect(await hasTwitchScope(dbWith([row('streamer', null)]), 'bits:read')).toBe(false);
  });

  it('asks the account that would make the call', async () => {
    const db = dbWith([row('streamer', ['moderator:manage:shield_mode']), row('bot', [])]);
    expect(await hasTwitchScope(db, 'moderator:manage:shield_mode')).toBe(false);
    const solo = dbWith([row('streamer', ['moderator:manage:shield_mode'])]);
    expect(await hasTwitchScope(solo, 'moderator:manage:shield_mode')).toBe(true);
  });

  it('does not borrow the streamer scopes for a bot that is not read yet', async () => {
    const db = dbWith([row('streamer', ['moderator:manage:shield_mode']), row('bot', null)]);
    expect(await hasTwitchScope(db, 'moderator:manage:shield_mode')).toBe(false);
  });
});
