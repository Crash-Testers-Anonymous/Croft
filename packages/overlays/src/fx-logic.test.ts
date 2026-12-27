import { describe, expect, it } from 'vitest';

// A plain browser script: importing it sets globalThis.fxLogic.
// @ts-expect-error no types for the overlay script
await import('../public/overlays/emote-fx/logic.js');
// biome-ignore lint/suspicious/noExplicitAny: the overlay script has no types
const fx = (globalThis as any).fxLogic;

const names = (found: { name: string }[]) => found.map((e) => e.name);

describe('emotesIn', () => {
  it('reads Twitch positions as code points', () => {
    const found = fx.emotesIn({ text: '🔥 Kappa', emoteOffsets: { '25': ['2-6'] } });
    expect(names(found)).toEqual(['Kappa', '🔥']);
    expect(found[0].url).toContain('/emoticons/v2/25/');
    expect(found[1].url).toBeNull();
  });

  it('reads Kick tags, third-party words and emoji', () => {
    const found = fx.emotesIn(
      { text: 'hi [emote:37:KickW] catJAM constructor ❤️' },
      { catJAM: 'https://cdn.example/cat' },
    );
    expect(names(found)).toEqual(['KickW', 'catJAM', '❤️']);
  });

  it('finds nothing in plain text', () => {
    expect(fx.emotesIn({ text: 'hello 123 #' })).toEqual([]);
    expect(fx.emotesIn(undefined)).toEqual([]);
  });
});

describe('combo counter', () => {
  const kappa = [
    { name: 'Kappa', url: 'x' },
    { name: 'Kappa', url: 'x' },
  ];

  it('counts messages, not copies, and reports from the threshold', () => {
    const combo = fx.createCombo(() => 0);
    expect(combo.add(kappa, 3, 1000)).toEqual([]);
    expect(combo.add(kappa, 3, 1000)).toEqual([]);
    expect(combo.add(kappa, 3, 1000)[0].count).toBe(3);
  });

  it('starts over after a quiet window and forgets old emotes', () => {
    let now = 0;
    const combo = fx.createCombo(() => now);
    combo.add(kappa, 2, 1000);
    now = 1001;
    expect(combo.add(kappa, 2, 1000)).toEqual([]);
    now = 5000;
    combo.add([{ name: 'other', url: null }], 2, 1000);
    expect(combo.size()).toBe(1);
  });
});
