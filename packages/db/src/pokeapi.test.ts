import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPokeApi, type PokeCache } from './pokeapi.js';

const species = {
  results: [{ name: 'mr-mime', url: 'https://pokeapi.co/api/v2/pokemon-species/122/' }],
};

function memory(): PokeCache {
  const rows = new Map<string, string>();
  return {
    get: async (k) => rows.get(k) ?? null,
    set: async (k, v) => void rows.set(k, v),
  };
}

describe('pokeapi', () => {
  beforeEach(() => vi.useRealTimers());
  afterEach(() => vi.unstubAllGlobals());

  it('fetches once, then serves the species list and sprites from the cache after a restart', async () => {
    const fetch = vi.fn(async (url: string) =>
      url.endsWith('.png') ? new Response(new Uint8Array([1, 2, 3])) : Response.json(species),
    );
    vi.stubGlobal('fetch', fetch);
    const cache = memory();
    const first = createPokeApi(cache);
    expect(await first.listSpecies()).toEqual([{ id: 122, name: 'Mr Mime' }]);
    expect(await first.getSprite(122)).toEqual(Buffer.from([1, 2, 3]));

    const restarted = createPokeApi(cache);
    expect(await restarted.listSpecies()).toEqual([{ id: 122, name: 'Mr Mime' }]);
    expect(await restarted.getSprite(122)).toEqual(Buffer.from([1, 2, 3]));
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('works without a cache, retries after a failure and never fetches a bad id', async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(new Response('down', { status: 503 }))
      .mockResolvedValueOnce(Response.json(species));
    vi.stubGlobal('fetch', fetch);
    const api = createPokeApi(null);
    await expect(api.listSpecies()).rejects.toThrow('HTTP 503');
    expect(await api.listSpecies()).toHaveLength(1);
    expect(await api.getSprite(Number.NaN)).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('serves the picture of a known ball only', async () => {
    const fetch = vi.fn(async (_url: string) => new Response(new Uint8Array([4])));
    vi.stubGlobal('fetch', fetch);
    const api = createPokeApi(null);
    expect(await api.getBallSprite('lajet-ball')).toEqual(Buffer.from([4]));
    expect(fetch.mock.calls[0][0]).toMatch(/\/sprites\/items\/lajet-ball\.png$/);
    expect(await api.getBallSprite('../pokemon/1')).toBeNull();
    expect(await api.getBallSprite('stream')).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('keeps working when the cache itself fails', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(species)));
    const api = createPokeApi({
      get: async () => {
        throw new Error('db down');
      },
      set: async () => {
        throw new Error('db down');
      },
    });
    expect(await api.listSpecies()).toHaveLength(1);
  });
});
