import { GAME_IDS, GAMES, resolveGameSettings, type WheelEntry } from '@streamtool/shared';
import { describe, expect, it } from 'vitest';
import { pickWeighted, viewerFrom } from './common.js';
import { TRIVIA } from './data/trivia.js';
import { ANSWER_WORDS, GUESS_WORDS } from './data/words.js';
import { CATCHES } from './fishing.js';
import { isRight, markWord, optionIndex } from './guess.js';
import { multiplier, REEL } from './slots.js';
import { visibleSlices } from './wheel.js';

const deps = (value: number) => ({ random: () => value }) as never;

describe('settings', () => {
  it('leaves every game off on an install that has saved nothing', () => {
    for (const game of GAME_IDS) expect(resolveGameSettings(game, null).enabled).toBe(false);
  });

  it('clamps saved numbers to the field limits and ignores junk', () => {
    const { values } = resolveGameSettings('slots', {
      enabled: true,
      config: { minBet: -5, maxBet: 1e12, cooldownSeconds: 'soon', unknown: 1 },
    });
    const field = (key: string) => GAMES.slots.fields.find((f) => f.key === key);
    expect(values.minBet).toBe(field('minBet')?.min);
    expect(values.maxBet).toBe(field('maxBet')?.max);
    expect(values.cooldownSeconds).toBe(field('cooldownSeconds')?.default);
    expect(values).not.toHaveProperty('unknown');
  });
});

describe('odds', () => {
  it('draws in proportion to weight', () => {
    const items = [{ weight: 1 }, { weight: 3 }];
    expect(pickWeighted(deps(0.24), items)).toBe(0);
    expect(pickWeighted(deps(0.26), items)).toBe(1);
    expect(pickWeighted(deps(0.999999), items)).toBe(1);
  });

  it('keeps the house ahead on slots and fishing', () => {
    const total = REEL.reduce((n, r) => n + r.weight, 0);
    let slots = 0;
    for (const a of REEL) {
      for (const b of REEL) {
        for (const c of REEL) {
          const chance = (a.weight * b.weight * c.weight) / total ** 3;
          slots += chance * multiplier([a.symbol, b.symbol, c.symbol]);
        }
      }
    }
    expect(slots).toBeGreaterThan(0.6);
    expect(slots).toBeLessThan(1);

    const weight = CATCHES.reduce((n, c) => n + c.weight, 0);
    const fishing = CATCHES.reduce((n, c) => n + (c.weight / weight) * c.value, 0);
    expect(fishing).toBeGreaterThan(0.6);
    expect(fishing).toBeLessThan(1);
  });

  it('always shows the winning slice of an oversized wheel', () => {
    const slices = Array.from({ length: 500 }, (_, i) => ({ label: `${i}` }) as WheelEntry);
    let n = 0;
    const shown = visibleSlices({ random: () => (n++ * 0.137) % 1 } as never, slices, 437);
    expect(shown.slices).toHaveLength(60);
    expect(shown.slices[shown.winner].label).toBe('437');
  });
});

describe('guessing', () => {
  it('marks repeated letters only as often as the answer has them', () => {
    expect(markWord('apple', 'apple')).toEqual(['hit', 'hit', 'hit', 'hit', 'hit']);
    expect(markWord('geese', 'those')).toEqual(['miss', 'miss', 'miss', 'hit', 'hit']);
    expect(markWord('llama', 'hello')).toEqual(['near', 'near', 'miss', 'miss', 'miss']);
  });

  it('reads an answer by letter or by text', () => {
    const options = ['Paris', 'Rome', 'Oslo', 'Bern'];
    expect(optionIndex(options, 'B')).toBe(1);
    expect(optionIndex(options, ' oslo ')).toBe(2);
    expect(optionIndex(options, 'e')).toBe(-1);
  });

  it('forgives punctuation and case in a name', () => {
    expect(isRight('Mr Mime', 'mr. mime')).toBe(true);
    expect(isRight('Nidoran F', 'Nidoran')).toBe(true);
    expect(isRight('Pikachu', 'raichu')).toBe(false);
    expect(isRight('Pikachu', '???')).toBe(false);
  });
});

describe('bundled data', () => {
  it('has five-letter answers that are all guessable', () => {
    expect(ANSWER_WORDS.length).toBeGreaterThan(1000);
    expect(ANSWER_WORDS.filter((w) => !/^[a-z]{5}$/.test(w) || !GUESS_WORDS.has(w))).toEqual([]);
  });

  it('has four distinct options for every trivia question', () => {
    expect(TRIVIA.length).toBeGreaterThan(500);
    expect(TRIVIA.filter((row) => row.length !== 6 || new Set(row.slice(2)).size !== 4)).toEqual(
      [],
    );
  });
});

describe('who is playing', () => {
  it('has no viewer for dashboard and timer events', () => {
    const source = { userId: 'system', username: 'dashboard', displayName: 'Dashboard' };
    expect(viewerFrom({ platform: 'internal', source, data: {} } as never)).toBeNull();
    expect(viewerFrom({ platform: 'twitch', source, data: {} } as never)).toBeNull();
  });
});
