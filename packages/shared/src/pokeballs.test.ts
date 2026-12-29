import { expect, it } from 'vitest';
import { POKEBALLS } from './pokeballs.js';

it('has all 38 balls of the games and the drawn one, each once and short enough to store', () => {
  expect(new Set(POKEBALLS.map((b) => b.id)).size).toBe(39);
  expect(POKEBALLS).toHaveLength(39);
  expect(Math.max(...POKEBALLS.map((b) => b.id.length))).toBeLessThanOrEqual(16);
  expect(POKEBALLS.find((b) => b.id === 'laorigin-ball')).toEqual({
    id: 'laorigin-ball',
    name: 'Origin Ball',
    group: 'Hisui',
  });
});
