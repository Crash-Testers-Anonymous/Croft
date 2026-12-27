import {
  exactPattern,
  GAME_IDS,
  GAMES,
  MAX_RETURN,
  resolveGameSettings,
  type StreamEvent,
  type WheelEntry,
} from '@streamtool/shared';
import { describe, expect, it } from 'vitest';
import { evaluateConditionTree, isLikelyCatastrophicRegex } from '../conditions.js';
import { pickWeighted, viewerFrom } from './common.js';
import { BLOCKED_WORDS } from './data/blocked.js';
import { TRIVIA } from './data/trivia.js';
import { ANSWER_WORDS, GUESS_WORDS } from './data/words.js';
import { CATCHES, catchPoints } from './fishing.js';
import { isRight, markWord, optionIndex } from './guess.js';
import { escapeChance, HEIST_EVENTS, MAX_CREW } from './heist.js';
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

  const slotsReturn = () => {
    const total = REEL.reduce((n, r) => n + r.weight, 0);
    let sum = 0;
    for (const a of REEL) {
      for (const b of REEL) {
        for (const c of REEL) {
          const chance = (a.weight * b.weight * c.weight) / total ** 3;
          sum += chance * multiplier([a.symbol, b.symbol, c.symbol]);
        }
      }
    }
    return sum;
  };

  const range = (game: (typeof GAME_IDS)[number], key: string) => {
    const f = GAMES[game].fields.find((x) => x.key === key);
    if (!f) throw new Error(`${game} has no ${key}`);
    return f;
  };

  it('keeps the average return of every paid play under the stake', () => {
    expect(slotsReturn()).toBeGreaterThan(0.6);
    expect(slotsReturn()).toBeLessThan(1);

    // Every bait price: small ones are where rounding could tip it over.
    const weight = CATCHES.reduce((n, c) => n + c.weight, 0);
    const { min, max } = range('fishing', 'cost');
    expect(min).toBeGreaterThan(0);
    let worst = 0;
    for (const cost of [...Array.from({ length: 5000 }, (_, i) => min + i), max]) {
      const paid = CATCHES.reduce((n, c) => n + c.weight * catchPoints(cost, c.value), 0);
      worst = Math.max(worst, paid / weight / cost);
    }
    expect(worst).toBeLessThan(1);

    // Heist: the luckiest three events, every crew size and every setting.
    const best = HEIST_EVENTS.map(([, change]) => change)
      .sort((a, b) => b - a)
      .slice(0, 3)
      .reduce((a, b) => a + b);
    const success = range('heist', 'successPercent');
    const payout = range('heist', 'payoutPercent');
    let heist = 0;
    for (let s = success.min; s <= success.max; s++) {
      for (let p = payout.min; p <= payout.max; p++) {
        for (const crew of [1, 2, 10, MAX_CREW]) {
          heist = Math.max(heist, (escapeChance(s, crew, best, p) / 100) * (p / 100));
        }
      }
    }
    expect(heist).toBeLessThanOrEqual(MAX_RETURN + 1e-9);
  });

  it('charges no stake in the other games, apart from optional boss attacks', () => {
    // Boss attacks are capped at MAX_RETURN per player; the integration test covers the payout.
    const stakeFields = GAME_IDS.flatMap((game) =>
      GAMES[game].fields
        .filter((f) => ['cost', 'minBet', 'maxBet', 'attackCost'].includes(f.key))
        .map((f) => `${game}.${f.key}`),
    );
    expect(stakeFields.sort()).toEqual([
      'boss.attackCost',
      'fishing.cost',
      'heist.maxBet',
      'heist.minBet',
      'slots.maxBet',
      'slots.minBet',
    ]);
    expect(range('boss', 'attackCost').default).toBe(0);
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

describe('word block list', () => {
  const rot13 = (text: string) =>
    text.replace(/[a-z]/g, (c) => String.fromCharCode(((c.charCodeAt(0) - 84) % 26) + 97));

  it('removes every blocked word from both lists', () => {
    expect(BLOCKED_WORDS.size).toBeGreaterThan(100);
    for (const word of BLOCKED_WORDS) {
      expect(GUESS_WORDS.has(word)).toBe(false);
      expect(ANSWER_WORDS).not.toContain(word);
    }
  });

  it('covers slurs, hate and sexual violence, and keeps ordinary words', () => {
    // rot13, so the words are not spelled out here.
    const bad = 'fcvpf xvxrf tbbxf pbbaf puvax qnexl fnzob encrf encrq encre ylapu';
    for (const word of bad.split(' ').map(rot13)) expect(GUESS_WORDS.has(word)).toBe(false);
    for (const word of ['apple', 'grape', 'spike', 'flood', 'chess']) {
      expect(GUESS_WORDS.has(word)).toBe(true);
    }
  });
});

describe('reward trigger', () => {
  const matches = (reward: string, title: string) =>
    evaluateConditionTree(
      {
        kind: 'clause',
        clause: { kind: 'regex', field: 'rewardTitle', pattern: exactPattern(reward), flags: 'i' },
      },
      {
        event: { data: { rewardTitle: title } } as unknown as StreamEvent,
        getVariable: async () => null,
      },
    );

  it('matches the whole title only, in any case', async () => {
    expect(await matches('Spin', 'sPIN')).toBe(true);
    expect(await matches('Spin', 'Spin the other wheel')).toBe(false);
    expect(await matches('Spin', 'Re-spin')).toBe(false);
    expect(await matches('Spin (x2)? [a+b]', 'spin (x2)? [a+b]')).toBe(true);
    expect(await matches('a.c', 'abc')).toBe(false);
  });

  it('is accepted by the check on saved patterns', () => {
    expect(isLikelyCatastrophicRegex(exactPattern('(a+)+ {2,}*'))).toBe(false);
  });
});

describe('who is playing', () => {
  it('has no viewer for dashboard and timer events', () => {
    const source = { userId: 'system', username: 'dashboard', displayName: 'Dashboard' };
    expect(viewerFrom({ platform: 'internal', source, data: {} } as never)).toBeNull();
    expect(viewerFrom({ platform: 'twitch', source, data: {} } as never)).toBeNull();
  });
});
