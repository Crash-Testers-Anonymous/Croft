import { describe, expect, it } from 'vitest';
import { canSeeRunHistory } from './history-access';

describe('run history access', () => {
  it('is for the owner and editors only', () => {
    expect(['owner', 'editor'].map((r) => canSeeRunHistory(r as never))).toEqual([true, true]);
    expect(['mod', 'viewer', 'noaccess'].map((r) => canSeeRunHistory(r as never))).toEqual([
      false,
      false,
      false,
    ]);
    expect(canSeeRunHistory(undefined)).toBe(false);
  });
});
