import { describe, expect, it } from 'vitest';
import { AdaptivePoller } from './quota.js';

// H3a in the engineering review: YouTube's Live Chat API quota is a real ceiling even for a
// single, correctly-configured self-hosted install (~86k units/day at the naive 5s poll interval
// vs. a 10k/day default allocation) — AdaptivePoller is the mechanism that backs the poll
// interval off under quota/rate pressure and eases it back down on sustained success. No test
// coverage existed for this at all before this file.
describe('AdaptivePoller', () => {
  it('starts at baseMs when there is no server-recommended interval', () => {
    const poller = new AdaptivePoller(5000, 60_000);
    expect(poller.nextInterval()).toBe(5000);
  });

  it('never polls faster than YouTube-s own recommended pollingIntervalMillis', () => {
    const poller = new AdaptivePoller(5000, 60_000);
    expect(poller.nextInterval(8000)).toBe(8000);
    expect(poller.nextInterval(2000)).toBe(5000); // server suggests faster than our floor — floor wins
  });

  it('doubles the backoff factor on each quota warning, capped at 8x', () => {
    const poller = new AdaptivePoller(1000, 100_000);
    expect(poller.nextInterval()).toBe(1000);
    poller.onQuotaWarning();
    expect(poller.nextInterval()).toBe(2000);
    poller.onQuotaWarning();
    expect(poller.nextInterval()).toBe(4000);
    poller.onQuotaWarning();
    expect(poller.nextInterval()).toBe(8000);
    poller.onQuotaWarning();
    expect(poller.nextInterval()).toBe(8000); // capped at 8x baseMs' worth of backoff, not 16x
  });

  it('never exceeds maxMs even under heavy backoff', () => {
    const poller = new AdaptivePoller(10_000, 30_000);
    poller.onQuotaWarning();
    poller.onQuotaWarning();
    poller.onQuotaWarning();
    expect(poller.nextInterval()).toBeLessThanOrEqual(30_000);
  });

  it('eases the backoff factor back down (not an instant reset) on sustained success', () => {
    const poller = new AdaptivePoller(1000, 100_000);
    poller.onQuotaWarning();
    poller.onQuotaWarning();
    const backedOff = poller.nextInterval();
    expect(backedOff).toBe(4000);

    poller.onSuccess();
    const afterOneSuccess = poller.nextInterval();
    expect(afterOneSuccess).toBeLessThan(backedOff);
    expect(afterOneSuccess).toBeGreaterThan(1000); // eased, not reset to baseline in one step

    // Repeated success eventually returns to baseline, never overshoots below it.
    for (let i = 0; i < 50; i++) poller.onSuccess();
    expect(poller.nextInterval()).toBe(1000);
  });

  it('onSuccess is a no-op once already at baseline (no overshoot below baseMs)', () => {
    const poller = new AdaptivePoller(1000, 100_000);
    poller.onSuccess();
    poller.onSuccess();
    expect(poller.nextInterval()).toBe(1000);
  });
});
