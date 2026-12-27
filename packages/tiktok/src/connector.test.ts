import { afterEach, describe, expect, it, vi } from 'vitest';
import { TikTokConnector } from './connector.js';
import { loadTikTokAccount } from './repo.js';

vi.mock('ioredis', () => ({
  Redis: class {
    quit = vi.fn();
  },
}));
vi.mock('./repo.js', () => ({ loadTikTokAccount: vi.fn() }));

describe('TikTokConnector.connect', () => {
  afterEach(() => vi.useRealTimers());

  it('keeps polling when the first read of platform_accounts fails', async () => {
    vi.useFakeTimers();
    vi.mocked(loadTikTokAccount)
      .mockRejectedValueOnce(new Error('relation "platform_accounts" does not exist'))
      .mockResolvedValue(null);
    const connector = new TikTokConnector();

    await connector.connect({ db: {} as never, redisUrl: 'redis://unused', configPollMs: 1000 });
    await vi.advanceTimersByTimeAsync(1000);

    expect(loadTikTokAccount).toHaveBeenCalledTimes(2);
    expect(connector.isConnected()).toBe(true);
    await connector.disconnect();
  });
});
