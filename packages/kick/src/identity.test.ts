import { describe, expect, it } from 'vitest';
import { syntheticUserId } from './identity.js';

describe('syntheticUserId', () => {
  it('is deterministic for the same seed', () => {
    expect(syntheticUserId('alice')).toBe(syntheticUserId('alice'));
  });

  it('differs for different seeds', () => {
    expect(syntheticUserId('alice')).not.toBe(syntheticUserId('bob'));
  });

  it('is prefixed so it cannot collide with a real kick:<id> userId', () => {
    expect(syntheticUserId('alice')).toMatch(/^anon:[0-9a-f]{16}$/);
  });
});
