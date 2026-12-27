import { describe, expect, it } from 'vitest';
import { STARTER_COMMANDS } from './starter-commands.js';

describe('STARTER_COMMANDS', () => {
  it('uses each command word once', () => {
    const words = Object.values(STARTER_COMMANDS).map((c) => c.command.toLowerCase());
    expect(words.filter((w, i) => words.indexOf(w) !== i)).toEqual([]);
  });
});
