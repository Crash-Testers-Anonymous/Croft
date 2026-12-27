import { describe, expect, it, vi } from 'vitest';
import { getAdBreakSnapshot } from './ad-break.js';

const now = 1_000_000;
function db(row: unknown) {
  const chain = { from: () => chain, orderBy: () => chain, limit: async () => (row ? [row] : []) };
  return { select: vi.fn(() => chain) } as never;
}

describe('getAdBreakSnapshot', () => {
  it('gives the time left of a running break', async () => {
    const row = { endsAt: new Date(now + 41_200), endedAt: null, durationSeconds: 90 };
    expect(await getAdBreakSnapshot(db(row), now)).toEqual({
      secondsLeft: 42,
      durationSeconds: 90,
    });
  });

  it('is null when no break is running', async () => {
    expect(await getAdBreakSnapshot(db(null), now)).toBeNull();
    const over = { endsAt: new Date(now - 1), endedAt: null, durationSeconds: 90 };
    expect(await getAdBreakSnapshot(db(over), now)).toBeNull();
  });
});
