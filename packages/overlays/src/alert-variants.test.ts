import { describe, expect, it } from 'vitest';
import { checkVariant } from './alert-variants.js';

const base = { eventType: 'cheer', name: 'Big', minAmount: 1000 };

describe('checkVariant', () => {
  it('fills defaults and drops unknown keys', () => {
    const v = checkVariant({ ...base, config: { sound: 'coin', nonsense: 1 } });
    expect(v.config).toMatchObject({ sound: 'coin', message: '{message}', volume: 80 });
    expect(v.config).not.toHaveProperty('nonsense');
    expect(v.enabled).toBe(true);
  });

  it.each([
    { eventType: 'nope' },
    { name: '' },
    { name: 'x'.repeat(81) },
    { minAmount: -1 },
    { minAmount: Number.NaN },
    { config: { volume: 101 } },
    { config: { seconds: 61 } },
    { config: { title: 'x'.repeat(201) } },
    { config: { sound: 'airhorn' } },
    { config: { image: '../../etc/passwd' } },
    { config: { colour: 'red' } },
  ])('refuses %j', (bad) => {
    expect(() => checkVariant({ ...base, ...bad })).toThrow();
  });
});
