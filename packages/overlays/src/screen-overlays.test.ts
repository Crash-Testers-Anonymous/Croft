import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadOverlay } from './test-page.js';

const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const who = (n: number) => ({ id: `twitch:${n}`, name: `Viewer${n}`, outfit: 'default' });

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('avatars overlay', () => {
  const nodes = (page: ReturnType<typeof loadOverlay>) => page.element('floor').children;
  const names = (page: ReturnType<typeof loadOverlay>) =>
    nodes(page)
      .map((n) => n.children[1].textContent)
      .sort();

  it('frees everyone when two people hug the same target', async () => {
    const state = () => ({ enabled: true, max: 20, idleMinutes: 10, avatars: [1, 2, 3].map(who) });
    const page = loadOverlay('avatars', { state });
    for (const n of [1, 2, 3]) page.send('avatar.seen', who(n));
    for (const n of [1, 2]) {
      page.send('avatar.action', {
        ...who(n),
        action: 'hug',
        targetId: 'twitch:3',
        target: who(3),
      });
    }
    await page.run(20_000, advance);
    const before = nodes(page).map((n) => n.style.transform);
    await page.run(1_000, advance);
    const after = nodes(page).map((n) => n.style.transform);
    // Walking again: all three moved.
    expect(after.filter((t, i) => t !== before[i])).toHaveLength(3);
  });

  it('?max= keeps who is on screen across refreshes', async () => {
    let newest = 1;
    const page = loadOverlay('avatars', {
      search: '?max=2',
      state: () => ({
        enabled: true,
        max: 20,
        idleMinutes: 10,
        // Newest first, as the server sends it.
        avatars: [who(newest + 2), who(newest + 1), who(newest)],
      }),
    });
    page.connect();
    await advance(1);
    const first = names(page);
    expect(first).toHaveLength(2);
    newest = 2;
    await advance(15_000);
    // Viewer2 and Viewer3 are still listed, so the pair on screen stays.
    expect(names(page)).toEqual(first);
  });
});

describe('catch overlay', () => {
  const spawn = (id: number, name: string) => ({
    spawnId: id,
    pokemon: { id, name },
    expiresAt: new Date(Date.now() + 90_000).toISOString(),
  });

  it('finishes a catch before showing a Pokemon that appeared during it', async () => {
    const page = loadOverlay('catch');
    page.send('catch.spawn', spawn(1, 'Pidgey'));
    page.send('catch.throw', { spawnId: 1, user: 'Ann', ball: 'poke', caught: true });
    await advance(1_000);
    page.send('catch.spawn', spawn(2, 'Rattata'));
    page.send('catch.throw', { spawnId: 2, user: 'Bo', ball: 'poke', caught: false });
    await advance(1_300);
    expect(page.element('banner').textContent).toBe('Ann caught Pidgey!');
    await advance(3_000);
    expect(page.element('banner').textContent).toContain('Rattata');
    await advance(3_500);
    expect(page.element('thrower').textContent).toBe('Bo: it broke free!');
    expect(page.element('stage').classList.contains('away')).toBe(false);
  });
});
