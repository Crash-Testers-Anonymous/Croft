import { describe, expect, it } from 'vitest';
import { resolveUserLevel } from './chat.js';

describe('resolveUserLevel', () => {
  it('defaults to everyone when there is no userInfo at all', () => {
    expect(resolveUserLevel(undefined)).toBe('everyone');
  });

  it('ranks broadcaster above every other badge', () => {
    expect(resolveUserLevel({ isBroadcaster: true, isMod: true, isVip: true })).toBe('broadcaster');
  });

  it('ranks moderator above vip/subscriber', () => {
    expect(resolveUserLevel({ isMod: true, isVip: true, isSubscriber: true })).toBe('moderator');
  });

  it('ranks vip above subscriber', () => {
    expect(resolveUserLevel({ isVip: true, isSubscriber: true })).toBe('vip');
  });

  it('falls back to subscriber, then everyone', () => {
    expect(resolveUserLevel({ isSubscriber: true })).toBe('subscriber');
    expect(resolveUserLevel({})).toBe('everyone');
  });
});
