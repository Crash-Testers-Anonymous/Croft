import { describe, expect, it } from 'vitest';
import { parseSubathonArgs } from './stream-timers.js';

describe('parseSubathonArgs', () => {
  it('reads the commands and their times', () => {
    expect(parseSubathonArgs('start', '')).toEqual({ command: 'start', ms: undefined });
    expect(parseSubathonArgs('start', '2h')).toEqual({ command: 'start', ms: 7_200_000 });
    expect(parseSubathonArgs('add', '5m')).toEqual({ command: 'add', ms: 300_000 });
    expect(parseSubathonArgs('pause', '')).toEqual({ command: 'pause' });
  });

  it('refuses nonsense and an add without a time', () => {
    expect(parseSubathonArgs('add', '')).toBeNull();
    expect(parseSubathonArgs('add', 'lots')).toBeNull();
    expect(parseSubathonArgs('explode', '')).toBeNull();
  });
});
