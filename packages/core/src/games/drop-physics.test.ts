import { describe, expect, it } from 'vitest';
import { dayIn, parachute, plinko, proximityScore } from './drop-physics.js';

describe('drop physics', () => {
  it('lands in the same place for the same seed, always on screen', () => {
    expect(parachute(42)).toEqual(parachute(42));
    expect(parachute(42)).not.toEqual(parachute(43));
    for (let seed = 0; seed < 500; seed++) {
      const { start, landing } = parachute(seed);
      for (const x of [start, landing]) {
        expect(x).toBeGreaterThanOrEqual(0.05);
        expect(x).toBeLessThanOrEqual(0.95);
      }
    }
  });

  it('pays the full amount on the target and nothing far away', () => {
    expect(proximityScore(0.5, 0.5, 100)).toBe(100);
    expect(proximityScore(0.6, 0.5, 100)).toBeGreaterThan(proximityScore(0.7, 0.5, 100));
    expect(proximityScore(0.95, 0.5, 100)).toBe(0);
    expect(proximityScore(0.05, 0.9, 100)).toBe(0);
  });

  it('bounces a plinko ball into the slot its path leads to', () => {
    const { path, slot } = plinko(7, 6);
    expect(path).toHaveLength(6);
    expect(slot).toBe(path.filter(Boolean).length);
    expect(plinko(7, 6)).toEqual({ path, slot });
    const slots = new Set(Array.from({ length: 2000 }, (_, seed) => plinko(seed, 6).slot));
    expect([...slots].sort()).toEqual([0, 1, 2, 3, 4, 5, 6]);
  });

  it('starts a new day at midnight in the configured zone', () => {
    const late = new Date('2030-01-02T07:30:00Z');
    expect(dayIn('UTC', late)).toBe('2030-01-02');
    expect(dayIn('America/Los_Angeles', late)).toBe('2030-01-01');
  });
});
