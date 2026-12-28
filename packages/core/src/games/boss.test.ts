import { expect, it } from 'vitest';
import { splitPool } from './boss.js';

const free = (...scores: number[]) => scores.map((score) => ({ score, most: 1_000_000 }));
const sum = (points: number[]) => points.reduce((a, b) => a + b, 0);

it('pays every point, by damage, the rest to the best', () => {
  expect(splitPool(1000, free(75, 25))).toEqual([750, 250]);
  expect(splitPool(100, free(1, 1, 1))).toEqual([34, 33, 33]);
  expect(splitPool(2, free(5, 3, 1))).toEqual([1, 1, 0]);
  expect(splitPool(0, free(5))).toEqual([0]);
  for (let n = 1; n < 40; n++) {
    const players = free(...Array.from({ length: n }, (_, i) => 97 - i * 2));
    expect(sum(splitPool(997, players))).toBe(997);
  }
});

it('gives what one player may not have to the others, and keeps what nobody may have', () => {
  const [a, b] = [
    { score: 90, most: 19 },
    { score: 10, most: 100 },
  ];
  expect(splitPool(100, [a, b])).toEqual([19, 81]);
  expect(splitPool(1000, [a, b])).toEqual([19, 100]);
  expect(splitPool(100, [{ score: 0, most: 50 }])).toEqual([0]);
});
