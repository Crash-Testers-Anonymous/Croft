import { describe, expect, it } from 'vitest';
import { STARTER_COMMANDS } from './starter-commands.js';

describe('Twitch tool starter commands', () => {
  // Command keywords match by substring, so one name inside another would run both.
  it('never share a substring with another command', () => {
    const names = Object.values(STARTER_COMMANDS).map((c) => c.command);
    for (const mine of ['pick', 'panic', 'checkvip']) {
      expect(names.filter((n) => n !== mine && (n.includes(mine) || mine.includes(n)))).toEqual([]);
    }
  });
});
