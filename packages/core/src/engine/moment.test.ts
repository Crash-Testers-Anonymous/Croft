import { describe, expect, it } from 'vitest';
import { momentDescription, planMoment } from './moment.js';

const all = { twitch: true, obs: true, discord: true, discordPurposes: ['clips'] };

describe('mark the moment', () => {
  it('does all four and posts the clip to the clips channel', () => {
    const { commands, skipped } = planMoment({}, 'boss', all);
    expect(commands.map((c) => c.part)).toEqual(['marker', 'chapter', 'replay', 'clip']);
    expect(commands.at(-1)?.payload).toEqual({ announce: { purpose: 'clips', message: 'boss' } });
    expect(skipped).toEqual([]);
  });

  it('names everything it cannot do', () => {
    const { commands, skipped } = planMoment({}, 'x', {
      twitch: false,
      obs: false,
      discord: false,
      discordPurposes: [],
    });
    expect(commands).toEqual([]);
    expect(skipped).toHaveLength(4);
  });

  it('respects parts switched off and says when the clip cannot be posted', () => {
    const { commands, skipped } = planMoment(
      { marker: false, chapter: false, replay: false },
      'x',
      { ...all, discordPurposes: [] },
    );
    expect(commands.map((c) => c.payload)).toEqual([{}]);
    expect(skipped[0]).toMatch(/Discord/);
  });

  it('takes the description from the step, then chat, and limits it', () => {
    expect(momentDescription('fixed', ['a'])).toBe('fixed');
    expect(momentDescription('', ['boss', 'fight'])).toBe('boss fight');
    expect(momentDescription(undefined, [])).toBe('Marked moment');
    expect(momentDescription('y'.repeat(500), [])).toHaveLength(140);
  });
});
