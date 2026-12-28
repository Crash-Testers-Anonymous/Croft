import { expect, it, vi } from 'vitest';
import { tally } from './tally.js';

it('reports the number once a minute, and nothing when there is none', () => {
  vi.useFakeTimers();
  const report = vi.fn();
  const count = tally(report);
  for (let i = 0; i < 5; i++) count();
  expect(report).not.toHaveBeenCalled();
  vi.advanceTimersByTime(60_000);
  expect(report.mock.calls).toEqual([[5]]);
  vi.advanceTimersByTime(600_000);
  count();
  vi.advanceTimersByTime(60_000);
  expect(report.mock.calls).toEqual([[5], [1]]);
  vi.useRealTimers();
});
