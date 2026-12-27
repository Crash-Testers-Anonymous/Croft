import { describe, expect, it } from 'vitest';
import {
  checkValue,
  definitionProblem,
  type EffectParam,
  isPlayerName,
  matchEffect,
  pickValues,
  renderCommand,
  resolveValues,
} from './game-effects.js';
import { ALLOWED_GAME_KEYS } from './game-keys.js';
import { GAME_PACKS } from './game-packs/index.js';

const MC = '[A-Za-z0-9_]{3,16}';
const mob: EffectParam = {
  name: 'mob',
  label: 'Mob',
  by: 'viewer',
  type: 'choice',
  options: ['zombie', 'cave_spider'],
  default: 'zombie',
};
const count: EffectParam = {
  name: 'count',
  label: 'How many',
  by: 'streamer',
  type: 'int',
  min: 1,
  max: 5,
  default: 2,
};
const NASTY = [
  'Steve run op Evil',
  'Steve\nop Evil',
  'Steve;op',
  '@a',
  '@e[type=player]',
  '"Steve"',
  '{Steve}',
  '../x',
  'Steve ',
  '',
  'ab',
  'a'.repeat(17),
  'Stève',
];

describe('player names', () => {
  it.each(['Steve', 'a_1', 'A2345678901234_6'])('accepts %s', (name) => {
    expect(isPlayerName(name, MC)).toBe(true);
  });
  it.each(NASTY)('refuses %j', (name) => {
    expect(isPlayerName(name, MC)).toBe(false);
  });
  it('cannot be fooled by a pattern without anchors, or by something that is not text', () => {
    expect(isPlayerName('x Steve x', 'Steve')).toBe(false);
    expect(isPlayerName(['Steve'], MC)).toBe(false);
    expect(isPlayerName(undefined, MC)).toBe(false);
  });
});

describe('values', () => {
  it('only takes options that exist, however they are written', () => {
    expect(checkValue(mob, 'Cave Spider', MC)).toBe('cave_spider');
    expect(() => checkValue(mob, 'dragon', MC)).toThrow('pick one of zombie, cave_spider');
    for (const text of NASTY) expect(() => checkValue(mob, text, MC)).toThrow();
  });
  it('keeps numbers inside their limits', () => {
    expect(checkValue(count, '5', MC)).toBe(5);
    for (const bad of ['0', '6', '-1', '2.5', '1e1', 'x', '', Number.NaN, 99]) {
      expect(() => checkValue(count, bad, MC)).toThrow();
    }
  });
  it('ignores a viewer who picks a value that belongs to the streamer', () => {
    expect(pickValues([count, mob], ['zombie', '5'], MC)).toEqual({ mob: 'zombie' });
    expect(resolveValues([mob, count], { count: 5 }, { count: 3 }, MC)).toEqual({
      mob: 'zombie',
      count: 3,
    });
  });
});

describe('renderCommand', () => {
  it('fills in values', () => {
    expect(renderCommand('give {player} {n}', { player: 'Steve', n: 3 })).toBe('give Steve 3');
  });
  it('leaves braces that are not placeholders alone', () => {
    expect(renderCommand('summon x {Tags:["croft_{request}"]}', { request: 7 })).toBe(
      'summon x {Tags:["croft_7"]}',
    );
  });
  it('refuses a dangerous value even when an earlier check was skipped', () => {
    for (const player of NASTY.filter((n) => !/^\w+$/.test(n))) {
      expect(() => renderCommand('kick {player}', { player })).toThrow();
    }
  });
  it('refuses unknown placeholders, line breaks and endless commands', () => {
    expect(() => renderCommand('say {who}', {})).toThrow('unknown value');
    expect(() => renderCommand('say a\nop b', {})).toThrow();
    expect(() => renderCommand('x'.repeat(1001), {})).toThrow();
  });
});

describe('matchEffect', () => {
  const effects = [
    { key: 'night', name: 'Night' },
    { key: 'night_vision', name: 'Night vision' },
  ];
  it('prefers the longest name and returns the rest', () => {
    expect(matchEffect(['Night', 'VISION', 'now'], effects)).toEqual({
      effect: effects[1],
      rest: ['now'],
    });
    expect(matchEffect(['night', 'x'], effects)?.effect).toBe(effects[0]);
  });
  it('finds nothing in other words, or in only signs', () => {
    expect(matchEffect(['hello'], effects)).toBeNull();
    expect(matchEffect(['!!!'], effects)).toBeNull();
  });
});

describe('definitionProblem', () => {
  const run = [{ run: 'x {player}', ok: 'ok' }];
  it('wants an undo for an effect with a length', () => {
    expect(definitionProblem({ run }, 'rcon', 10)).toMatch('undoes');
    expect(definitionProblem({ run, undo: run }, 'rcon', 10)).toBeNull();
    expect(definitionProblem({ run }, 'rcon', 0)).toBeNull();
  });
  it('finds unknown placeholders and broken patterns before anybody pays', () => {
    expect(definitionProblem({ run: [{ run: '{nope}', ok: '.' }] }, 'rcon', 0)).toMatch('nope');
    expect(definitionProblem({ run: [{ run: 'x', ok: '(' }] }, 'rcon', 0)).toMatch('reply');
  });
  it('refuses options that could change a command', () => {
    const params = [{ ...mob, options: ['a b'], default: 'a b' }];
    expect(definitionProblem({ run, params }, 'rcon', 0)).toMatch('options');
  });
});

describe('key effects', () => {
  const problem = (key: object, seconds = 0) =>
    definitionProblem({ keys: [{ key: 'c', ...key }] }, 'keys', seconds);
  it('are refused when saved, if the helper would refuse them later', () => {
    expect(problem({}, 30)).toBeNull();
    expect(problem({}, 31)).toContain('30 seconds');
    expect(problem({ holdMs: 30_001 })).toContain('30 seconds');
    expect(problem({})).toContain('how long');
    expect(problem({ key: 'enter', holdMs: 50 })).toContain('not allowed');
    expect(problem({ holdMs: 50, times: 21 })).toContain('1 to 20');
  });
});

describe('game packs', () => {
  const effects = GAME_PACKS.flatMap((pack) => pack.effects.map((effect) => ({ pack, effect })));

  it.each(effects.map(({ pack, effect }) => [`${pack.id}/${effect.key}`, pack, effect] as const))(
    '%s is complete',
    (_name, pack, effect) => {
      const { definition, durationSeconds } = effect;
      expect(definitionProblem(definition, pack.connector, durationSeconds)).toBeNull();
      const keys = pack.effects.map((e) => e.key);
      expect(keys.filter((k) => k === effect.key)).toHaveLength(1);
      for (const key of definition.random ?? []) {
        expect(keys).toContain(key);
        expect(pack.effects.find((e) => e.key === key)?.definition.random).toBeUndefined();
      }
      for (const { key } of definition.keys ?? []) expect(ALLOWED_GAME_KEYS).toContain(key);
      expect(effect.pricePoints).toBeGreaterThan(0);
    },
  );

  it('has every kind of effect the Minecraft card asks for', () => {
    const keys = GAME_PACKS[0].effects.map((e) => e.key);
    for (const key of [
      'mob',
      'give_item',
      'take_item',
      'speed',
      'thunderstorm',
      'midnight',
      'teleport',
      'good_surprise',
      'bad_surprise',
    ]) {
      expect(keys).toContain(key);
    }
  });
});
