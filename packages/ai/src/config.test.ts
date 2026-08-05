import { describe, expect, it } from 'vitest';
import { CHAT_TIMEOUT_MS, capPromptLength, MAX_PROMPT_CHARS } from './config.js';

describe('capPromptLength', () => {
  it('returns text unchanged when at or under the max length', () => {
    const text = 'a'.repeat(MAX_PROMPT_CHARS);
    expect(capPromptLength(text)).toBe(text);
  });

  it('truncates text longer than MAX_PROMPT_CHARS and appends a truncation marker', () => {
    const text = 'a'.repeat(MAX_PROMPT_CHARS + 100);
    const result = capPromptLength(text);
    expect(result).toBe(`${'a'.repeat(MAX_PROMPT_CHARS)}\n[...truncated]`);
    expect(result.length).toBe(MAX_PROMPT_CHARS + '\n[...truncated]'.length);
  });

  it('leaves short text untouched', () => {
    expect(capPromptLength('hello')).toBe('hello');
  });

  it('exposes CHAT_TIMEOUT_MS and MAX_PROMPT_CHARS as positive numbers (env-driven defaults)', () => {
    expect(CHAT_TIMEOUT_MS).toBeGreaterThan(0);
    expect(MAX_PROMPT_CHARS).toBeGreaterThan(0);
  });
});
