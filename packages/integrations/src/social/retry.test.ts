import { describe, expect, it } from 'vitest';
import { linkFacets, NETWORK_CLIENTS } from './networks.js';
import { neutraliseMentions } from './post-text.js';

describe('post text', () => {
  it('neutralises mentions but not addresses or emails', () => {
    expect(neutraliseMentions('@a (@b@c.d) x@y.z https://m.social/@me')).toBe(
      '@\u200ba (@\u200bb@c.d) x@y.z https://m.social/@me',
    );
  });

  it('counts heavy emoji by bytes for Bluesky and keeps punctuation out of links', () => {
    expect(NETWORK_CLIENTS.bluesky.length('👨‍👩‍👧‍👦'.repeat(200))).toBeGreaterThan(300);
    expect(linkFacets('see https://a.example/x.')[0]?.features[0]?.uri).toBe('https://a.example/x');
  });
});
