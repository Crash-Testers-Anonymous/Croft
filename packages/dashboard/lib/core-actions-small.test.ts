/**
 * Coverage for the smaller core-backed dashboard action files: loyalty (balance adjust),
 * stream-info (title update + CoreApiError unwrapping), home-feed (visibility filter + clear/
 * unclear cutoff), variables (set/delete with best-effort JSON parse), counters, and queue.
 * Each of these is requireRole/requireExactRoles-gated then a thin core.* passthrough — the
 * value here is pinning the exact path/body shape and the validation edge cases.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { requireRoleMock, requireExactRolesMock, coreMock, revalidatePathMock } = vi.hoisted(() => ({
  requireRoleMock: vi.fn(),
  requireExactRolesMock: vi.fn(),
  coreMock: { post: vi.fn(), put: vi.fn(), del: vi.fn(), get: vi.fn() },
  revalidatePathMock: vi.fn(),
}));
vi.mock('@/lib/authz', () => ({
  requireRole: requireRoleMock,
  requireExactRoles: requireExactRolesMock,
}));
vi.mock('@/lib/core', async () => {
  const actual = await vi.importActual<typeof import('./core')>('./core');
  return { ...actual, core: coreMock };
});
vi.mock('next/cache', () => ({ revalidatePath: revalidatePathMock }));

function formData(entries: Record<string, string>): FormData {
  const fd = new FormData();
  for (const [k, v] of Object.entries(entries)) fd.set(k, v);
  return fd;
}

beforeEach(() => {
  requireRoleMock.mockReset().mockResolvedValue({ userId: 1, role: 'editor' });
  requireExactRolesMock.mockReset().mockResolvedValue({ userId: 1, role: 'mod' });
  coreMock.post.mockReset().mockResolvedValue(undefined);
  coreMock.put.mockReset().mockResolvedValue(undefined);
  coreMock.del.mockReset().mockResolvedValue(undefined);
  revalidatePathMock.mockReset();
});

describe('loyalty-actions', () => {
  it('adjustBalance posts delta/username and requires owner/editor/mod', async () => {
    const { adjustBalance } = await import('./loyalty-actions');
    await adjustBalance(
      formData({ platform: 'twitch', userId: '123', username: 'bob', delta: '50' }),
    );
    expect(requireExactRolesMock).toHaveBeenCalledWith(['owner', 'editor', 'mod']);
    expect(coreMock.post).toHaveBeenCalledWith('/loyalty/twitch/123/adjust', {
      delta: 50,
      username: 'bob',
    });
    expect(revalidatePathMock).toHaveBeenCalledWith('/loyalty');
  });

  it('defaults username to userId when username is blank', async () => {
    const { adjustBalance } = await import('./loyalty-actions');
    await adjustBalance(formData({ platform: 'twitch', userId: '123', delta: '10' }));
    expect(coreMock.post).toHaveBeenCalledWith('/loyalty/twitch/123/adjust', {
      delta: 10,
      username: '123',
    });
  });

  it('throws when delta is zero (falsy) or platform/userId missing', async () => {
    const { adjustBalance } = await import('./loyalty-actions');
    await expect(
      adjustBalance(formData({ platform: 'twitch', userId: '1', delta: '0' })),
    ).rejects.toThrow('Platform, user ID, and a non-zero amount are required');
    await expect(adjustBalance(formData({ userId: '1', delta: '10' }))).rejects.toThrow();
  });
});

describe('stream-info-actions', () => {
  it('updateStreamTitle posts the trimmed title and revalidates /', async () => {
    const { updateStreamTitle } = await import('./stream-info-actions');
    await updateStreamTitle(formData({ title: '  New Title  ' }));
    expect(coreMock.post).toHaveBeenCalledWith('/stream/title', { title: 'New Title' });
    expect(revalidatePathMock).toHaveBeenCalledWith('/');
  });

  it('throws when title is blank', async () => {
    const { updateStreamTitle } = await import('./stream-info-actions');
    await expect(updateStreamTitle(formData({ title: '   ' }))).rejects.toThrow(
      'Title is required.',
    );
  });

  it('unwraps a CoreApiError into a plain Error with the same message', async () => {
    const { CoreApiError } = await import('./core');
    coreMock.post.mockRejectedValue(new CoreApiError(502, 'core is down'));
    const { updateStreamTitle } = await import('./stream-info-actions');
    await expect(updateStreamTitle(formData({ title: 'x' }))).rejects.toThrow('core is down');
  });

  it('rethrows a non-CoreApiError unchanged', async () => {
    coreMock.post.mockRejectedValue(new Error('network exploded'));
    const { updateStreamTitle } = await import('./stream-info-actions');
    await expect(updateStreamTitle(formData({ title: 'x' }))).rejects.toThrow('network exploded');
  });
});

describe('home-feed-actions', () => {
  it('updateHomeFeedFilter stores the checked visibleTypes (including empty array)', async () => {
    const fd = new FormData();
    fd.append('visibleTypes', 'chat.message');
    fd.append('visibleTypes', 'follow');
    const { updateHomeFeedFilter } = await import('./home-feed-actions');
    await updateHomeFeedFilter(fd);
    expect(coreMock.put).toHaveBeenCalledWith('/variables/global/home_feed_visible_types', {
      value: ['chat.message', 'follow'],
    });
  });

  it('updateHomeFeedFilter stores an empty array when nothing is checked', async () => {
    const { updateHomeFeedFilter } = await import('./home-feed-actions');
    await updateHomeFeedFilter(new FormData());
    expect(coreMock.put).toHaveBeenCalledWith('/variables/global/home_feed_visible_types', {
      value: [],
    });
  });

  it('clearHomeFeed sets the cutoff to now; unclearHomeFeed clears it to null', async () => {
    const { clearHomeFeed, unclearHomeFeed } = await import('./home-feed-actions');
    await clearHomeFeed();
    const [, clearBody] = coreMock.put.mock.calls[0];
    expect(clearBody.value).toEqual(expect.any(String));
    expect(new Date(clearBody.value).toString()).not.toBe('Invalid Date');

    await unclearHomeFeed();
    expect(coreMock.put).toHaveBeenCalledWith('/variables/global/home_feed_cleared_at', {
      value: null,
    });
  });
});

describe('variables-actions', () => {
  it('setVariable stores parsed JSON when the value is valid JSON', async () => {
    const { setVariable } = await import('./variables-actions');
    await setVariable(formData({ scope: 'global', key: 'foo', value: '{"a":1}' }));
    expect(coreMock.put).toHaveBeenCalledWith('/variables/global/foo', {
      value: { a: 1 },
      userId: undefined,
    });
  });

  it('setVariable falls back to the raw string when value is not valid JSON', async () => {
    const { setVariable } = await import('./variables-actions');
    await setVariable(formData({ scope: 'global', key: 'foo', value: 'plain text' }));
    expect(coreMock.put).toHaveBeenCalledWith('/variables/global/foo', {
      value: 'plain text',
      userId: undefined,
    });
  });

  it('setVariable throws when key is blank', async () => {
    const { setVariable } = await import('./variables-actions');
    await expect(setVariable(formData({ value: 'x' }))).rejects.toThrow('Key is required');
  });

  it('setVariable includes userId when given', async () => {
    const { setVariable } = await import('./variables-actions');
    await setVariable(formData({ key: 'foo', value: '1', userId: '999' }));
    expect(coreMock.put).toHaveBeenCalledWith('/variables/global/foo', {
      value: 1,
      userId: '999',
    });
  });

  it('deleteVariable deletes by id and revalidates /variables', async () => {
    const { deleteVariable } = await import('./variables-actions');
    await deleteVariable(5);
    expect(coreMock.del).toHaveBeenCalledWith('/variables/5');
    expect(revalidatePathMock).toHaveBeenCalledWith('/variables');
  });
});

describe('counters-actions', () => {
  it('createCounter requires owner/editor/mod, trims name, coerces resetOnGameChange checkbox', async () => {
    const { createCounter } = await import('./counters-actions');
    await createCounter(formData({ name: ' Deaths ', resetOnGameChange: 'on' }));
    expect(requireExactRolesMock).toHaveBeenCalledWith(['owner', 'editor', 'mod']);
    expect(coreMock.post).toHaveBeenCalledWith('/counters', {
      name: 'Deaths',
      resetOnGameChange: true,
    });
  });

  it('createCounter throws when name is blank', async () => {
    const { createCounter } = await import('./counters-actions');
    await expect(createCounter(formData({ name: '  ' }))).rejects.toThrow('Name is required');
  });

  it('deleteCounter/adjustCounter/resetCounter hit the right endpoints', async () => {
    const { deleteCounter, adjustCounter, resetCounter } = await import('./counters-actions');
    await deleteCounter(1);
    expect(coreMock.del).toHaveBeenCalledWith('/counters/1');
    await adjustCounter(1, -5);
    expect(coreMock.post).toHaveBeenCalledWith('/counters/1/adjust', { delta: -5 });
    await resetCounter(1);
    expect(coreMock.post).toHaveBeenCalledWith('/counters/1/reset');
  });
});

describe('queue-actions', () => {
  it('removeFromQueueAction/clearQueueAction/popNextAction hit the right endpoints and role', async () => {
    const { removeFromQueueAction, clearQueueAction, popNextAction } = await import(
      './queue-actions'
    );
    await removeFromQueueAction('viewer1');
    expect(requireExactRolesMock).toHaveBeenCalledWith(['owner', 'editor', 'mod']);
    expect(coreMock.post).toHaveBeenCalledWith('/queue/remove', { username: 'viewer1' });

    await clearQueueAction();
    expect(coreMock.post).toHaveBeenCalledWith('/queue/clear');

    await popNextAction();
    expect(coreMock.post).toHaveBeenCalledWith('/queue/next');
  });

  it('updateMaxSizeAction floors a valid positive number', async () => {
    const { updateMaxSizeAction } = await import('./queue-actions');
    await updateMaxSizeAction(formData({ maxSize: '10.7' }));
    expect(coreMock.post).toHaveBeenCalledWith('/queue/config', { maxSize: 10 });
  });

  it('updateMaxSizeAction rejects zero, negative, and non-finite values', async () => {
    const { updateMaxSizeAction } = await import('./queue-actions');
    await expect(updateMaxSizeAction(formData({ maxSize: '0' }))).rejects.toThrow(
      'Max size must be a positive number.',
    );
    await expect(updateMaxSizeAction(formData({ maxSize: '-5' }))).rejects.toThrow();
    await expect(updateMaxSizeAction(formData({ maxSize: 'abc' }))).rejects.toThrow();
  });
});

describe('raffles-poll-actions', () => {
  it('createRaffle defaults name/winnerCount/subMultiplier and parses optional numeric fields', async () => {
    const { createRaffle } = await import('./raffles-poll-actions');
    await createRaffle(new FormData());
    expect(coreMock.post).toHaveBeenCalledWith('/raffles', {
      name: 'Raffle',
      winnerCount: 1,
      subMultiplier: 1,
      entryCost: null,
      durationSeconds: null,
    });
    expect(revalidatePathMock).toHaveBeenCalledWith('/raffles');
    expect(revalidatePathMock).toHaveBeenCalledWith('/raffle-poll-history');
  });

  it('createRaffle floors winnerCount to at least 1 and parses durationSeconds only when positive/finite', async () => {
    const { createRaffle } = await import('./raffles-poll-actions');
    await createRaffle(formData({ winnerCount: '0.5', durationSeconds: '-10' }));
    const [, body] = coreMock.post.mock.calls[0];
    expect(body.winnerCount).toBe(1);
    expect(body.durationSeconds).toBeNull();
  });

  it('closeRaffle/cancelRaffle post to the right endpoints', async () => {
    const { closeRaffle, cancelRaffle } = await import('./raffles-poll-actions');
    await closeRaffle();
    expect(coreMock.post).toHaveBeenCalledWith('/raffles/open/close');
    await cancelRaffle();
    expect(coreMock.post).toHaveBeenCalledWith('/raffles/open/cancel');
  });

  it('createPoll requires at least two non-blank options', async () => {
    const { createPoll } = await import('./raffles-poll-actions');
    await expect(createPoll(formData({ question: 'q', options: 'only one' }))).rejects.toThrow(
      'At least two options are required',
    );
  });

  it('createPoll parses newline-separated options, trimming and dropping blanks', async () => {
    const { createPoll } = await import('./raffles-poll-actions');
    await createPoll(formData({ question: 'Best game?', options: ' A \n\n B \n C ' }));
    expect(coreMock.post).toHaveBeenCalledWith('/polls', {
      question: 'Best game?',
      options: ['A', 'B', 'C'],
      subMultiplier: 1,
      durationSeconds: null,
    });
  });

  it('closePoll/cancelPoll post to the right endpoints', async () => {
    const { closePoll, cancelPoll } = await import('./raffles-poll-actions');
    await closePoll();
    expect(coreMock.post).toHaveBeenCalledWith('/polls/open/close');
    await cancelPoll();
    expect(coreMock.post).toHaveBeenCalledWith('/polls/open/cancel');
  });
});
