import { describe, expect, it } from 'vitest';
import { verticalYoutubeTitle, youtubeTitle } from './youtube-title.js';

describe('youtubeTitle', () => {
  it('drops angle brackets and stops at 100 characters', () => {
    expect(youtubeTitle('<b>hi</b>')).toBe('bhi/b');
    expect([...youtubeTitle('😀'.repeat(150))]).toHaveLength(100);
  });
});

describe('verticalYoutubeTitle', () => {
  it('puts " [Shorts]" behind the title until something else is saved', () => {
    expect(verticalYoutubeTitle('Hi')).toBe('Hi [Shorts]');
  });

  it('uses an own title exactly as typed, under the same text rules', () => {
    const affixes = { prefix: 'LIVE: ', suffix: ' #shorts' };
    expect(verticalYoutubeTitle('Main', { ...affixes, own: 'Tall one' })).toBe('Tall one');
    expect(verticalYoutubeTitle('Main', { ...affixes, own: '<Tall>' })).toBe('Tall');
    expect(verticalYoutubeTitle('Main', { ...affixes, own: '  ' })).toBe('LIVE: Main #shorts');
  });

  it('takes a prefix, a suffix, both or neither', () => {
    expect(verticalYoutubeTitle('Main', { prefix: '📱 ', suffix: '' })).toBe('📱 Main');
    expect(verticalYoutubeTitle('Main', { suffix: ' #tall' })).toBe('Main #tall');
    expect(verticalYoutubeTitle('Main', { prefix: 'V | ', suffix: ' | V' })).toBe('V | Main | V');
    expect(verticalYoutubeTitle('Main', { prefix: '', suffix: '' })).toBe('Main');
  });

  it('does not add them twice', () => {
    expect(verticalYoutubeTitle('Main [Shorts]')).toBe('Main [Shorts]');
    expect(verticalYoutubeTitle('V: Main', { prefix: 'V: ', suffix: '' })).toBe('V: Main');
  });

  it('shortens the main title, never the prefix or the suffix', () => {
    const prefix = 'p'.repeat(40);
    const suffix = ` ${'s'.repeat(39)}`;
    const title = verticalYoutubeTitle('m'.repeat(100), { prefix, suffix });
    expect(title).toBe(`${prefix}${'m'.repeat(20)}${suffix}`);
    expect(verticalYoutubeTitle(`${'m'.repeat(100)} [Shorts]`)).toBe(`${'m'.repeat(91)} [Shorts]`);
    expect([...verticalYoutubeTitle('😀'.repeat(100))]).toHaveLength(100);
  });

  it('cuts a prefix or suffix to 40 characters', () => {
    const title = verticalYoutubeTitle('x', { prefix: 'a'.repeat(60), suffix: '' });
    expect(title).toBe(`${'a'.repeat(40)}x`);
  });
});
