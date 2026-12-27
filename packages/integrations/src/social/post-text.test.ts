import { describe, expect, it } from 'vitest';
import { NETWORK_CLIENTS } from './networks.js';
import { DEFAULT_LIVE_TEMPLATE, fillTemplate, fitPost } from './post-text.js';

const vars = {
  title: 'Speedrun night',
  game: 'Celeste',
  link: 'https://twitch.tv/x',
  platforms: '',
};
const { bluesky, mastodon } = NETWORK_CLIENTS;

describe('fillTemplate', () => {
  it('fills the default template', () => {
    expect(fillTemplate(DEFAULT_LIVE_TEMPLATE, vars)).toBe(
      '🔴 Live now: Speedrun night\nPlaying: Celeste\nhttps://twitch.tv/x',
    );
  });

  it('drops a line whose value is missing', () => {
    expect(fillTemplate(DEFAULT_LIVE_TEMPLATE, { ...vars, game: '' })).toBe(
      '🔴 Live now: Speedrun night\nhttps://twitch.tv/x',
    );
  });

  it('turns a typed \\n into a line break and leaves unknown braces alone', () => {
    expect(fillTemplate('{title}\\n{nope}', vars)).toBe('Speedrun night\n{nope}');
  });
});

describe('fitPost', () => {
  it('shortens the title to the limit and keeps the link whole', () => {
    const long = fitPost(
      DEFAULT_LIVE_TEMPLATE,
      { ...vars, title: '🎉'.repeat(600) },
      bluesky.limit,
      bluesky.length,
    );
    expect(bluesky.length(long)).toBeLessThanOrEqual(300);
    expect(long.endsWith('https://twitch.tv/x')).toBe(true);
    expect(long).toContain('…');
    expect(Buffer.from(long, 'utf8').toString()).toBe(long);
  });

  it('counts a link as 23 characters on Mastodon', () => {
    expect(mastodon.length(`a https://example.com/${'x'.repeat(100)}`)).toBe(25);
  });

  it('cuts an oversized template but still ends with the link', () => {
    const text = fitPost(`${'word '.repeat(100)}{link}`, vars, 300, bluesky.length);
    expect(bluesky.length(text)).toBeLessThanOrEqual(300);
    expect(text.endsWith('\nhttps://twitch.tv/x')).toBe(true);
  });
});
