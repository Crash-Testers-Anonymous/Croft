import { describe, expect, it } from 'vitest';
import {
  cleanTranslation,
  normaliseSpeechSettings,
  parseTranslateArgs,
  worthTranslating,
} from './translation.js';

describe('speech settings', () => {
  it('is off by default and ignores nonsense', () => {
    const s = normaliseSpeechSettings({ autoPerMinute: 999, chatTranslateTo: 'xx' });
    expect(s).toMatchObject({ autoTranslate: false, autoPerMinute: 10, chatTranslateTo: 'en' });
  });
});

describe('worthTranslating', () => {
  it('skips commands, links, our own translations and short noise', () => {
    for (const text of [
      '!song',
      '/ban bob',
      'lol',
      'see https://x.example now',
      '🌐 a: hi there',
    ]) {
      expect(worthTranslating(text), text).toBe(false);
    }
    expect(worthTranslating('hola a todos')).toBe(true);
    expect(worthTranslating('こんにちは')).toBe(true);
  });
});

describe('parseTranslateArgs', () => {
  it('takes a language only when it is unambiguous', () => {
    expect(parseTranslateArgs(['to:es', 'good', 'night'])).toEqual({
      to: 'es',
      text: 'good night',
    });
    expect(parseTranslateArgs(['German', 'hi'])).toEqual({ to: 'de', text: 'hi' });
    expect(parseTranslateArgs(['de', 'nada'])).toEqual({ text: 'de nada' });
    expect(parseTranslateArgs([])).toEqual({ text: '' });
  });
});

describe('cleanTranslation', () => {
  it('cannot post a chat command and drops model reasoning', () => {
    expect(cleanTranslation('<think>hm</think>\n"/ban someone"')).toBe('ban someone');
    expect(cleanTranslation('.timeout x\nsecond line')).toBe('timeout x second line');
    expect(cleanTranslation('a'.repeat(999))).toHaveLength(300);
  });
});
