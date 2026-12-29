import { describe, expect, it } from 'vitest';
import { lightRuleFor, normaliseLightsSettings, parseColour } from './lights.js';

describe('parseColour', () => {
  it('takes names and hex, and nothing else', () => {
    expect(parseColour('Hot Pink')).toBe('#ff1aa0');
    expect(parseColour('#F80')).toBe('#ff8800');
    expect(parseColour('constructor')).toBeNull();
    expect(parseColour('red; drop')).toBeNull();
  });
});

describe('light settings', () => {
  it('has every event off and only ever keeps light entities', () => {
    const s = normaliseLightsSettings({
      entities: ['light.a', 'light.a', 'switch.heater', 'light.b/../x'],
    });
    expect(s.entities).toEqual(['light.a']);
    expect(lightRuleFor(s, 'subscribe')).toBeNull();
    expect(lightRuleFor(s, 'raid')).toBeNull();
  });

  it('maps every sub event to one rule and bounds the time', () => {
    const s = normaliseLightsSettings({
      rules: { subscribe: { enabled: true, seconds: 100000 } },
    });
    for (const type of ['subscribe', 'subscribe.gift', 'subscribe.milestone']) {
      expect(lightRuleFor(s, type)).toMatchObject({ mode: 'flash', seconds: 6 });
    }
  });
});
