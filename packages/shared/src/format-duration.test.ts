import { describe, expect, it } from 'vitest';
import { formatDuration } from './format-duration.js';

describe('formatDuration', () => {
  it('reports sub-minute durations as "less than a minute"', () => {
    expect(formatDuration(30_000)).toBe('less than a minute');
    expect(formatDuration(0)).toBe('less than a minute');
  });

  it('shows minutes only under an hour', () => {
    expect(formatDuration(45 * 60_000)).toBe('45m');
  });

  it('shows hours and minutes, omitting a zero minutes part', () => {
    expect(formatDuration(2 * 60 * 60_000 + 14 * 60_000)).toBe('2h 14m');
    expect(formatDuration(3 * 60 * 60_000)).toBe('3h');
  });

  it('shows days, hours, and minutes together, omitting zero parts', () => {
    expect(formatDuration(25 * 60 * 60_000 + 5 * 60_000)).toBe('1d 1h 5m');
    expect(formatDuration(2 * 24 * 60 * 60_000)).toBe('2d');
  });
});
