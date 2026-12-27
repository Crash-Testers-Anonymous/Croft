import { describe, expect, it } from 'vitest';
import { evaluateGoal, goalConfigs } from './goals.js';

const rules = { target: 100, joke: false, closeAt: 90, step: 25 };

describe('evaluateGoal', () => {
  it('completes at the target', () => {
    expect(evaluateGoal(99, 0, rules)).toMatchObject({ target: 100, completed: false });
    expect(evaluateGoal(100, 0, rules)).toMatchObject({ completed: true, moved: false });
  });

  it('moves the goal once each time chat gets close', () => {
    const joke = { ...rules, joke: true };
    expect(evaluateGoal(89, 0, joke)).toMatchObject({ target: 100, moves: 0, moved: false });
    expect(evaluateGoal(90, 0, joke)).toMatchObject({ target: 125, moves: 1, moved: true });
    // the same progress again does not move it twice
    expect(evaluateGoal(90, 1, joke)).toMatchObject({ target: 125, moved: false });
    expect(evaluateGoal(113, 1, joke)).toMatchObject({ target: 150, moves: 2, moved: true });
  });

  it('lets one big jump past the target win', () => {
    expect(evaluateGoal(300, 0, { ...rules, joke: true })).toMatchObject({ completed: true });
  });

  it('terminates for tiny targets', () => {
    expect(evaluateGoal(1, 0, { ...rules, target: 1, joke: true }).completed).toBe(true);
  });

  it('goes back to the set target when joke mode is switched off', () => {
    expect(evaluateGoal(110, 3, rules)).toMatchObject({ target: 100, completed: true, moves: 3 });
  });
});

describe('goalConfigs', () => {
  it('returns only switched-on goals', () => {
    expect(goalConfigs({})).toEqual([]);
    expect(goalConfigs({ subOn: true, subTarget: 50, subStart: 5, subLabel: '' })).toEqual([
      expect.objectContaining({ kind: 'sub', target: 50, start: 5, label: 'Sub goal' }),
    ]);
  });
});
