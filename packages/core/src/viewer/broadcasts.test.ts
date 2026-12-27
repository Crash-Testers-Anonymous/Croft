import { describe, expect, it } from 'vitest';
import { toBroadcasts } from './broadcasts.js';

const at = (iso: string) => new Date(`2027-03-${iso}Z`);
const span = (from: string, to: string | null) => ({
  startedAt: at(from),
  endedAt: to ? at(to) : null,
});
const now = at('05T20:00');

describe('toBroadcasts', () => {
  it('counts two platforms in one stream once', () => {
    const all = toBroadcasts([span('01T18:00', '01T21:00'), span('01T18:05', '01T20:00')], now);
    expect(all).toEqual([{ start: at('01T18:00'), end: at('01T21:00'), live: false }]);
  });

  it('joins a reconnect within 30 minutes and splits a later stream on the same day', () => {
    const all = toBroadcasts(
      [span('01T10:00', '01T11:00'), span('01T11:20', '01T12:00'), span('01T12:31', '01T13:00')],
      now,
    );
    expect(all.map((b) => b.start)).toEqual([at('01T10:00'), at('01T12:31')]);
  });

  it('does not let a session closed days late swallow later streams', () => {
    const all = toBroadcasts([span('01T10:00', '04T10:00'), span('03T10:00', '03T12:00')], now);
    expect(all.map((b) => b.start)).toEqual([at('01T10:00'), at('03T10:00')]);
  });

  it('is live while any platform is, but not for a session left open over a day', () => {
    expect(toBroadcasts([span('05T19:00', null)], now)[0].live).toBe(true);
    expect(toBroadcasts([span('03T19:00', null)], now)[0].live).toBe(false);
  });
});
