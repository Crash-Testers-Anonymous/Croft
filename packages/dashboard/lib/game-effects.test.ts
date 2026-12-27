import type { EffectDefinition } from '@streamtool/shared';
import { describe, expect, it } from 'vitest';
import { commandLines, effectPatch, keyLines, numberOrNull, problemText } from './game-effects';

describe('game effects forms', () => {
  it('keeps "free" and "not for sale" apart', () => {
    expect(numberOrNull('0')).toBe(0);
    expect(numberOrNull(' ')).toBeNull();
    expect(numberOrNull(null)).toBeNull();
  });
  it('reads the effect form, with numbers as numbers', () => {
    const form = new FormData();
    form.set('pricePoints', '0');
    form.set('priceBits', '');
    form.set('onSub', 'on');
    form.set('value.count', '3');
    form.set('value.item', 'bread');
    form.set('value.evil', 'x');
    const definition = {
      params: [
        { name: 'count', type: 'int' },
        { name: 'item', type: 'choice' },
      ],
    } as unknown as EffectDefinition;
    expect(effectPatch(form, definition)).toMatchObject({
      pricePoints: 0,
      priceBits: null,
      onSub: true,
      guestAllowed: false,
      values: { count: 3, item: 'bread' },
    });
  });
  it('splits commands and their expected replies', () => {
    expect(commandLines('say hi => ^ok\n\n time set day ')).toEqual([
      { run: 'say hi', ok: '^ok' },
      { run: 'time set day', ok: '.' },
    ]);
  });
  it('reads keys', () => {
    expect(keyLines('Space 200\nleft')).toEqual([{ key: 'space', holdMs: 200 }, { key: 'left' }]);
  });
  it('shows what core said, and nothing strange otherwise', () => {
    expect(problemText('{"error":"unknown game"}')).toBe('unknown game');
    const fields = { error: 'invalid', details: { fieldErrors: { priceTip: ['too small'] } } };
    expect(problemText(JSON.stringify(fields))).toBe('priceTip: too small');
    expect(problemText('<html>')).toContain('did not work');
  });
});
