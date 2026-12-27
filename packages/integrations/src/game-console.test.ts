import { ANY_REPLY, type GameOp } from '@streamtool/shared';
import { describe, expect, it, vi } from 'vitest';
import { runConsoleOp } from './game-console.js';

const op = (over: Partial<GameOp>): GameOp => ({
  opId: 'o',
  phase: 'apply',
  connector: 'minecraft',
  gameId: 1,
  ...over,
});
const commands = [
  { run: 'one', ok: '^yes' },
  { run: 'two', ok: '^yes' },
];

describe('an own effect without an expected reply', () => {
  const own = op({ commands: [{ run: 'x', ok: ANY_REPLY }] });
  it.each([
    'Unknown or incomplete command, see below for errornonsense<--[HERE]',
    'Unknown command. Type "/help" for help',
    'No player was found',
    'Incorrect argument for commandtime query daytime<--[HERE]',
    "Can't find element 'minecraft:nonsense' of type 'minecraft:entity_type'",
    'Cannot execute command. Error: (command):1: unexpected symbol',
    '',
  ])('fails on %j', async (reply) => {
    expect((await runConsoleOp(own, async () => reply)).ok).toBe(false);
  });
  it.each(['Set the time to 1000', 'Gave 3 [Diamond] to Steve', 'Saved the game', 'ok'])(
    'works with %j',
    async (reply) => {
      expect((await runConsoleOp(own, async () => reply)).ok).toBe(true);
    },
  );
});

describe('runConsoleOp', () => {
  it('is ok only when every reply is the expected one', async () => {
    expect(await runConsoleOp(op({ commands }), async () => 'yes!')).toEqual({ ok: true });
  });
  it('stops at the first refusal and says whether something already happened', async () => {
    const send = vi.fn(async (c: string) => (c === 'one' ? 'No player was found' : 'yes'));
    expect(await runConsoleOp(op({ commands }), send)).toMatchObject({ ok: false, touched: false });
    expect(send).toHaveBeenCalledTimes(1);
    const half = async (c: string) => (c === 'one' ? 'yes' : '');
    expect(await runConsoleOp(op({ commands }), half)).toMatchObject({ ok: false, touched: true });
  });
  it('treats an empty reply as "did not happen"', async () => {
    const result = await runConsoleOp(op({ commands }), async () => '');
    expect(result.error).toContain('is the player online');
  });
  it('tries every command of an undo, and still reports the failed one', async () => {
    const send = vi.fn(async (c: string) => (c === 'one' ? 'no' : 'yes'));
    const result = await runConsoleOp(op({ phase: 'undo', commands }), send);
    expect(send).toHaveBeenCalledTimes(2);
    expect(result).toMatchObject({ ok: false, confirmed: ['two'] });
  });
  it('counts a broken connection as "may have happened"', async () => {
    const result = await runConsoleOp(op({ commands }), async () => {
      throw new Error('socket closed');
    });
    expect(result).toMatchObject({ ok: false, touched: true, error: 'socket closed' });
  });
  it('reads values, and fails when they are not there', async () => {
    const captures = [{ run: 'time', pattern: 'is (?<clock>\\d+)' }];
    expect(await runConsoleOp(op({ captures }), async () => 'time is 77')).toEqual({
      ok: true,
      values: [{ clock: '77' }],
    });
    expect((await runConsoleOp(op({ captures }), async () => 'what?')).ok).toBe(false);
    const renamed = [{ run: 'new', or: 'time', pattern: 'is (?<clock>\\d+)' }];
    const old = async (c: string) => (c === 'time' ? 'time is 5' : 'Unknown command');
    expect(await runConsoleOp(op({ captures: renamed }), old)).toEqual({
      ok: true,
      values: [{ clock: '5' }],
    });
  });
});
