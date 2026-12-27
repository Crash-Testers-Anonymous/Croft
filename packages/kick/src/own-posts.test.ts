import { describe, expect, it } from 'vitest';
import { isOwnPost, rememberPost } from './own-posts.js';

describe('own posts on Kick', () => {
  it('recognises the echo of a post once, from the posting account only', () => {
    rememberPost('123', 'hello chat ', 1000);
    expect(isOwnPost('kick:9', 'hello chat', 1500)).toBe(false);
    expect(isOwnPost('kick:123', 'something typed', 1500)).toBe(false);
    expect(isOwnPost('kick:123', 'hello chat', 1500)).toBe(true);
    // The streamer typing the same words afterwards is a real message.
    expect(isOwnPost('kick:123', 'hello chat', 1600)).toBe(false);
  });

  it('forgets a post whose echo never came', () => {
    rememberPost('123', 'late', 1000);
    expect(isOwnPost('kick:123', 'late', 62_000)).toBe(false);
  });
});
