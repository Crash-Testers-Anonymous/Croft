import { missingTwitchFeatures, TWITCH_SCOPES, twitchScopeRole } from '@streamtool/shared';
import { describe, expect, it, vi } from 'vitest';
import type { TwitchAuth } from './auth.js';
import { fetchGrantedScopes, syncGrantedScopes } from './scopes.js';

const reply = (scopes: string[]) =>
  vi.fn(async (_url: unknown, init?: RequestInit) => {
    const auth = new Headers(init?.headers).get('authorization');
    const list = auth === 'OAuth tok-bot' ? ['moderator:manage:shield_mode'] : scopes;
    return new Response(JSON.stringify({ scopes: list }));
  }) as unknown as typeof fetch;

const fakeDb = () => {
  const set = vi.fn(() => ({ where: vi.fn(async () => undefined) }));
  return { db: { update: vi.fn(() => ({ set })) } as never, set };
};

const fakeAuth = (botUserId: string | null) =>
  ({
    streamerUserId: 's',
    botUserId,
    authProvider: {
      getAccessTokenForUser: vi.fn(async (id: string) => ({
        accessToken: id === 's' ? 'tok-streamer' : 'tok-bot',
      })),
    },
  }) as unknown as TwitchAuth;

describe('granted scopes', () => {
  it('rejects a failed validate call', async () => {
    const fail = vi.fn(async () => new Response('', { status: 401 })) as unknown as typeof fetch;
    await expect(fetchGrantedScopes('x', fail)).rejects.toThrow('401');
  });

  it('answers from the real list and stores it', async () => {
    const { db, set } = fakeDb();
    const has = await syncGrantedScopes(db, fakeAuth(null), reply(['chat:read']));
    expect(has('chat:read')).toBe(true);
    expect(has('channel:read:ads')).toBe(false);
    expect(set).toHaveBeenCalledWith({ grantedScopes: ['chat:read'] });
  });

  it('checks moderator scopes against the bot token', async () => {
    const has = await syncGrantedScopes(fakeDb().db, fakeAuth('b'), reply([]));
    expect(has('moderator:manage:shield_mode')).toBe(true);
    expect(has('channel:read:ads')).toBe(false);
  });

  it('never throws and assumes yes when scopes cannot be read', async () => {
    const down = vi.fn(async () => {
      throw new Error('offline');
    }) as unknown as typeof fetch;
    const has = await syncGrantedScopes(fakeDb().db, fakeAuth(null), down);
    expect(has('channel:read:ads')).toBe(true);
  });
});

describe('missing features', () => {
  it('claims nothing before the scopes are read', () => {
    expect(missingTwitchFeatures(null, 'streamer', false)).toEqual([]);
  });

  it('names what an old token is missing', () => {
    const old = TWITCH_SCOPES.slice(0, 13);
    const features = missingTwitchFeatures(old, 'streamer', false);
    expect(features).toContain('ads');
    expect(features).toContain('raids');
  });

  it('has a feature name for every scope that is asked for', () => {
    const names = missingTwitchFeatures([], 'streamer', false);
    expect(names).toHaveLength(TWITCH_SCOPES.length);
    expect(names.filter((name) => name.includes(':'))).toEqual([]);
  });

  it('splits bot and streamer when there is a bot', () => {
    expect(missingTwitchFeatures([], 'bot', true)).toContain('shield mode');
    expect(missingTwitchFeatures([], 'streamer', true)).not.toContain('shield mode');
    expect(twitchScopeRole('bits:read', true)).toBe('streamer');
  });
});
