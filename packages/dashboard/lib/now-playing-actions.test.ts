import { describe, expect, it, vi } from 'vitest';

const saved: Record<string, unknown>[] = [];
vi.mock('next/cache', () => ({ revalidatePath: () => {} }));
vi.mock('@/lib/authz', () => ({ requireRole: async () => {} }));
vi.mock('@streamtool/shared', () => ({ encryptSecret: (v: string) => `enc(${v})` }));
vi.mock('@/lib/now-playing-settings', () => ({ nowPlayingFromForm: () => ({}) }));
vi.mock('@/lib/now-playing-store', () => ({
  nowPlayingRow: async () => ({ settings: { navidromeUser: 'kept' } }),
  saveNowPlayingRow: async (patch: Record<string, unknown>) => {
    saved.push(patch);
  },
}));

const { newPlayerToken } = await import('./now-playing-actions.js');

describe('newPlayerToken', () => {
  it('hands the token out once and stores it encrypted', async () => {
    const token = await newPlayerToken();
    expect(token.length).toBeGreaterThanOrEqual(32);
    expect(saved[0]).toEqual({ settings: { navidromeUser: 'kept', apiToken: `enc(${token})` } });
    expect(await newPlayerToken()).not.toBe(token);
  });
});
