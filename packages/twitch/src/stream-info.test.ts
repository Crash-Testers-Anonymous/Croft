import { expect, it, vi } from 'vitest';
import { handleCommand } from './commands.js';

const results: unknown[] = [];
const db = {
  update: () => ({ set: (row: unknown) => ({ where: async () => results.push(row) }) }),
};

it('sets the title even when Twitch does not know the game, and says so', async () => {
  const updateChannelInfo = vi.fn(async () => {});
  const api = {
    channels: { updateChannelInfo },
    games: { getGameByName: async (n: string) => (n === 'Tetris' ? { id: '1', name: n } : null) },
    search: { searchCategories: async () => ({ data: [{ id: '2', name: 'Tetris 99' }] }) },
  };
  const push = (game: string) =>
    handleCommand(
      {
        target: 'twitch',
        type: 'stream.update_info',
        payload: { title: 'Hi', batchId: 'b', game },
      } as never,
      { broadcasterId: 'b1', moderatorId: 'b1', api: api as never, chat: null, db: db as never },
    );
  await push('Tetris');
  await push('Tetr');
  expect(updateChannelInfo.mock.calls).toEqual([
    ['b1', { title: 'Hi', gameId: '1' }],
    ['b1', { title: 'Hi', gameId: undefined }],
  ]);
  expect(results).toMatchObject([
    { status: 'ok' },
    { status: 'failed', detail: expect.stringContaining('Did you mean Tetris 99?') },
  ]);
});
