import { GAME_PACKS, type PackEffect, resolveValues } from '@streamtool/shared';
import { describe, expect, it } from 'vitest';
import { type BuildInput, buildOperations, captureCommands } from './operations.js';

const pack = GAME_PACKS[0];
const effect = (key: string) => pack.effects.find((e) => e.key === key) as PackEffect;
const input = (key: string, players = ['Steve'], values = {}): BuildInput => {
  const { definition, durationSeconds } = effect(key);
  return {
    definition,
    players,
    playerPattern: pack.playerPattern,
    values: resolveValues(definition.params ?? [], values, {}, pack.playerPattern),
    seconds: durationSeconds,
    requestId: 42,
    target: { connector: 'minecraft', gameId: 1 },
  };
};
const runs = (op: { commands?: Array<{ run: string }> } | null) => op?.commands?.map((c) => c.run);

describe('buildOperations', () => {
  it('builds the commands with the checked values', () => {
    const { apply, undo } = buildOperations(input('mob', ['Steve'], { mob: 'witch' }));
    expect(runs(apply)).toEqual(['execute at Steve run summon minecraft:witch ~2 ~ ~2']);
    expect(undo).toBeNull();
  });
  it('gives a timed effect its undo, for every player it hits', () => {
    const { apply, undo } = buildOperations(input('speed', ['Steve', 'Alex_1']));
    expect(runs(apply)).toHaveLength(2);
    expect(runs(undo)).toEqual([
      'effect clear Steve minecraft:speed',
      'effect clear Alex_1 minecraft:speed',
    ]);
  });
  it('undoes the world once, with what was read before', () => {
    const midnight = input('midnight', ['Steve', 'Alex']);
    expect(captureCommands(midnight)).toHaveLength(1);
    expect(runs(buildOperations(midnight, [{ clock: '1234' }]).undo)).toEqual(['time set 1234']);
  });
  it('refuses without the value, and refuses a strange one from the game', () => {
    expect(() => buildOperations(input('midnight'))).toThrow('clock');
    expect(() => buildOperations(input('midnight'), [{ clock: '1 run op x' }])).toThrow();
  });
  it('refuses a player name that is not one, even from the settings', () => {
    expect(() => buildOperations(input('mob', ['@a']))).toThrow('player name');
  });
  it('holds a key for the length of the effect when nothing else is said', () => {
    const { apply, undo } = buildOperations({
      ...input('mob'),
      definition: { keys: [{ key: 'left' }, { key: 'c', holdMs: 50 }] },
      seconds: 2,
      target: { connector: 'keys', gameId: 1 },
    });
    expect(apply.keys?.map((k) => k.holdMs)).toEqual([2000, 50]);
    expect(undo).not.toBeNull();
  });
});
