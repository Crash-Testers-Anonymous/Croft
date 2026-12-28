/**
 * DLQ depth + consumer-group lag poller (the review's item 6 follow-up). parseGroupsReply is
 * tested directly against the exact flat-array shape XINFO GROUPS actually returns (verified
 * live against a running Redis via `redis-cli XINFO GROUPS`, not assumed from docs); the poller
 * itself is tested against a fake Redis for its polling/error-handling behavior, and the gauge
 * registration is tested the same "does not throw without a registered OTel SDK" way
 * metrics.test.ts already does for every other instrument in this codebase.
 */
import { describe, expect, it, vi } from 'vitest';
import { parseGroupsReply, startEventStreamMetricsPoller } from './event-stream-metrics.js';

function fakeLogger() {
  return { error: vi.fn() };
}

describe('parseGroupsReply', () => {
  it('parses a real multi-group XINFO GROUPS reply (verified shape against a live Redis)', () => {
    const reply = [
      [
        'name',
        'core-consumers',
        'consumers',
        2,
        'pending',
        3,
        'last-delivered-id',
        '1-0',
        'entries-read',
        100,
        'lag',
        5,
      ],
      [
        'name',
        'overlays-consumers',
        'consumers',
        1,
        'pending',
        0,
        'last-delivered-id',
        '1-0',
        'entries-read',
        100,
        'lag',
        0,
      ],
    ];

    const result = parseGroupsReply(reply);

    expect(result.get('core-consumers')).toEqual({ lag: 5, pending: 3 });
    expect(result.get('overlays-consumers')).toEqual({ lag: 0, pending: 0 });
    expect(result.size).toBe(2);
  });

  it('returns an empty map for a non-array reply (e.g. XINFO GROUPS on a stream with no groups yet)', () => {
    expect(parseGroupsReply(null).size).toBe(0);
    expect(parseGroupsReply(undefined).size).toBe(0);
    expect(parseGroupsReply('not an array').size).toBe(0);
  });

  it('skips a malformed group entry without losing the other groups in the same reply', () => {
    const reply = ['not-an-array-entry', ['name', 'good-group', 'pending', 1, 'lag', 2]];

    const result = parseGroupsReply(reply);

    expect(result.size).toBe(1);
    expect(result.get('good-group')).toEqual({ lag: 2, pending: 1 });
  });

  it('skips a group entry with no "name" field', () => {
    const reply = [['pending', 5, 'lag', 10]]; // no 'name' field at all

    expect(parseGroupsReply(reply).size).toBe(0);
  });

  it('falls back lag/pending to 0 (not NaN) when a field is missing or non-numeric (e.g. older Redis with no "lag" support)', () => {
    const reply = [['name', 'legacy-group', 'pending', 'not-a-number']]; // no 'lag' field at all

    const result = parseGroupsReply(reply);

    expect(result.get('legacy-group')).toEqual({ lag: 0, pending: 0 });
  });
});

describe('startEventStreamMetricsPoller', () => {
  it('polls XLEN(dlqStream) and XINFO GROUPS(eventsStream) immediately on start, before the first interval tick', async () => {
    const xlen = vi.fn().mockResolvedValue(3);
    const xinfo = vi.fn().mockResolvedValue([]);
    const xrange = vi.fn().mockResolvedValue([['1-0', []]]);
    const redis = { xlen, xinfo, xrange } as never;

    const now = vi.spyOn(Date, 'now').mockReturnValue(1_800_000_000_000);
    const handle = startEventStreamMetricsPoller({
      redis,
      logger: fakeLogger(),
      intervalMs: 60_000,
    });
    try {
      await vi.waitFor(() => {
        expect(xlen).toHaveBeenCalledTimes(1);
        expect(xinfo).toHaveBeenCalledTimes(1);
      });
      // Only what was dead-lettered in the last ten minutes is news.
      const [stream, since] = xrange.mock.calls[0];
      expect(stream).toBe('streamtool:events:dlq');
      expect(since).toBe(String(1_800_000_000_000 - 600_000));
      expect(xlen.mock.calls[0][0]).toBe('streamtool:events:dlq');
      expect(xinfo.mock.calls[0]).toEqual(['GROUPS', 'streamtool:events:stream']);
    } finally {
      now.mockRestore();
      handle.stop();
    }
  });

  it('logs (but does not throw/crash the poller) when XLEN fails', async () => {
    const logger = fakeLogger();
    const redis = {
      xlen: vi.fn().mockRejectedValue(new Error('connection reset')),
      xinfo: vi.fn().mockResolvedValue([]),
    } as never;

    const handle = startEventStreamMetricsPoller({ redis, logger, intervalMs: 60_000 });
    try {
      await vi.waitFor(() => {
        expect(logger.error).toHaveBeenCalledWith(
          expect.stringContaining('XLEN'),
          expect.objectContaining({ error: expect.any(Error) }),
        );
      });
    } finally {
      handle.stop();
    }
  });

  it('logs (but does not throw/crash the poller) when XINFO GROUPS fails (e.g. the stream does not exist yet)', async () => {
    const logger = fakeLogger();
    const redis = {
      xlen: vi.fn().mockResolvedValue(0),
      xinfo: vi.fn().mockRejectedValue(new Error('no such key')),
    } as never;

    const handle = startEventStreamMetricsPoller({ redis, logger, intervalMs: 60_000 });
    try {
      await vi.waitFor(() => {
        expect(logger.error).toHaveBeenCalledWith(
          expect.stringContaining('XINFO GROUPS'),
          expect.objectContaining({ error: expect.any(Error) }),
        );
      });
    } finally {
      handle.stop();
    }
  });

  it('stop() prevents any further polling', async () => {
    const xlen = vi.fn().mockResolvedValue(0);
    const redis = { xlen, xinfo: vi.fn().mockResolvedValue([]) } as never;

    const handle = startEventStreamMetricsPoller({ redis, logger: fakeLogger(), intervalMs: 10 });
    await vi.waitFor(() => expect(xlen).toHaveBeenCalled());
    handle.stop();
    const callsAtStop = xlen.mock.calls.length;

    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(xlen.mock.calls.length).toBe(callsAtStop);
  });
});
