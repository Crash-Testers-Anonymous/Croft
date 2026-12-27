import { describe, expect, it } from 'vitest';
import {
  checkViewerSettings,
  DEFAULT_VIEWER_SETTINGS,
  isHiddenViewer,
  parseMilestones,
  parseRanks,
  previousMonth,
  rankFor,
  viewerMonth,
} from './viewer-features.js';

describe('viewer settings', () => {
  it('parses and sorts milestones and ranks', () => {
    expect(parseMilestones(['10:250', '5:100'])).toEqual([
      { streak: 5, bonus: 100 },
      { streak: 10, bonus: 250 },
    ]);
    expect(parseRanks(['Big: Fan:50', 'New:0'])).toEqual([
      { name: 'New', at: 0 },
      { name: 'Big: Fan', at: 50 },
    ]);
  });

  it.each(['5', '0:10', '1.5:10', '5:-1', ':10', 'x:y'])('rejects the milestone %s', (line) => {
    expect(() => parseMilestones([line])).toThrow();
  });

  it('rejects a rank name over 40 characters', () => {
    expect(() => parseRanks([`${'a'.repeat(41)}:1`])).toThrow();
  });

  it('normalises hidden users', () => {
    const out = checkViewerSettings({
      ...DEFAULT_VIEWER_SETTINGS,
      hiddenUsers: [' @NightBot ', ''],
    });
    expect(out.hiddenUsers).toEqual(['nightbot']);
  });

  it('finds the rank and the next one', () => {
    const ranks = parseRanks(['A:10', 'B:20']);
    expect(rankFor(ranks, 5)).toEqual({ rank: null, next: { name: 'A', at: 10 } });
    expect(rankFor(ranks, 10).rank?.name).toBe('A');
    expect(rankFor(ranks, 99)).toEqual({ rank: { name: 'B', at: 20 }, next: null });
  });

  it('hides listed names and names containing a blocked word', () => {
    const settings = { hiddenUsers: ['nightbot'] };
    expect(isHiddenViewer(settings, [], 'NightBot')).toBe(true);
    expect(isHiddenViewer(settings, ['slur'], 'x', 'a SLUR here')).toBe(true);
    expect(isHiddenViewer(settings, ['slur'], 'alice', undefined)).toBe(false);
  });

  it('takes the month from Pacific time, not UTC', () => {
    expect(viewerMonth(new Date('2027-02-01T07:59:00Z'))).toBe('2027-01');
    expect(viewerMonth(new Date('2027-02-01T08:00:00Z'))).toBe('2027-02');
    // Daylight saving: UTC-7.
    expect(viewerMonth(new Date('2027-07-01T07:00:00Z'))).toBe('2027-07');
    expect(previousMonth('2027-01')).toBe('2026-12');
    expect(previousMonth('2027-11')).toBe('2027-10');
  });
});
