import type { ApiClient } from '@twurple/api';
import { describe, expect, it, vi } from 'vitest';
import { findGame } from './api.js';

const client = (exact: unknown, search: { id: string; name: string }[] = []) =>
  ({
    games: { getGameByName: vi.fn(async () => exact) },
    search: { searchCategories: vi.fn(async () => ({ data: search })) },
  }) as unknown as ApiClient;

describe('findGame', () => {
  it('takes the game with that name, however it is capitalised', async () => {
    expect(await findGame(client({ id: '1', name: 'Tetris' }), 'Tetris')).toEqual({ id: '1' });
    const found = client(null, [
      { id: '2', name: 'Tetris 99' },
      { id: '1', name: 'Tetris' },
    ]);
    expect(await findGame(found, 'tetris')).toEqual({ id: '1' });
  });

  it('never guesses: it names what is close instead', async () => {
    const close = client(null, [
      { id: '2', name: 'Tetris 99' },
      { id: '3', name: 'Tetris Effect' },
    ]);
    expect(await findGame(close, 'tetr')).toEqual({ close: ['Tetris 99', 'Tetris Effect'] });
    expect(await findGame(client(null), 'zzz')).toEqual({ close: [] });
  });
});
