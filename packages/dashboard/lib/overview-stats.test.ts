import { describe, expect, it } from 'vitest';
import { parseMonthParam } from './overview-stats.js';

describe('parseMonthParam', () => {
  it('parses a valid yyyy-mm into a UTC month range', () => {
    const { start, end, key } = parseMonthParam('2026-02');
    expect(key).toBe('2026-02');
    expect(start.toISOString()).toBe('2026-02-01T00:00:00.000Z');
    expect(end.toISOString()).toBe('2026-03-01T00:00:00.000Z');
  });

  it('rolls December into January of the next year', () => {
    const { start, end, key } = parseMonthParam('2025-12');
    expect(key).toBe('2025-12');
    expect(start.toISOString()).toBe('2025-12-01T00:00:00.000Z');
    expect(end.toISOString()).toBe('2026-01-01T00:00:00.000Z');
  });

  it('falls back to the current UTC month for a missing param', () => {
    const now = new Date();
    const expectedKey = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
    expect(parseMonthParam(undefined).key).toBe(expectedKey);
  });

  it('falls back to the current UTC month for a malformed param', () => {
    const now = new Date();
    const expectedKey = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
    expect(parseMonthParam('not-a-month').key).toBe(expectedKey);
  });

  it('normalizes an out-of-range month via JS Date rollover rather than rejecting it', () => {
    // "13" still matches the regex's \d{2} — Date.UTC(2026, 12, 1) rolls that over to
    // January 2027, same as Date.UTC's usual month-overflow behavior everywhere else.
    expect(parseMonthParam('2026-13').key).toBe('2027-01');
  });
});
