// The alert box page script against a stand-in DOM: nothing may leave an alert stuck.
import { afterEach, describe, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const element = () => {
  const classes = new Set<string>();
  return {
    classList: {
      add: (c: string) => classes.add(c),
      remove: (c: string) => classes.delete(c),
      contains: (c: string) => classes.has(c),
    },
    dataset: {},
    style: { setProperty() {} },
    textContent: '',
    replaceChildren() {},
    appendChild() {},
  };
};

describe('alert box script', () => {
  it('clamps the volume and moves on even when sound throws', async () => {
    vi.useFakeTimers();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const elements: Record<string, ReturnType<typeof element>> = {};
    const handlers: Record<string, (e: unknown) => void> = {};
    let settings: (s: object) => void = () => {};
    const volumes: number[] = [];
    vi.stubGlobal('window', globalThis);
    vi.stubGlobal('location', { search: '?volume=200' });
    vi.stubGlobal('requestAnimationFrame', (fn: () => void) => fn());
    vi.stubGlobal('document', {
      documentElement: element(),
      getElementById: (id: string) => {
        elements[id] ??= element();
        return elements[id];
      },
    });
    vi.stubGlobal('streamtool', {
      theme: { primary: '#38bdf8' },
      settings: (fn: (s: object) => void) => {
        settings = fn;
      },
      on: (type: string, fn: (e: unknown) => void) => {
        handlers[type] = fn;
      },
    });
    vi.stubGlobal(
      'Audio',
      class {
        set volume(v: number) {
          volumes.push(v);
          throw new Error('boom');
        }
      },
    );
    // @ts-expect-error no types for the overlay scripts
    await import('../public/overlays/alert-box/logic.js');
    // @ts-expect-error no types for the overlay scripts
    await import('../public/overlays/alert-box/script.js');
    settings({
      duration: 0,
      volume: 200,
      bgOpacity: 80,
      variants: [
        {
          id: 1,
          eventType: 'follow',
          minAmount: 0,
          enabled: true,
          volume: 100,
          soundFile: '/x.wav',
          message: '',
        },
      ],
    });
    const follow = (name: string) => ({
      type: 'follow',
      platform: 'twitch',
      source: { userId: name, displayName: name },
      data: {},
    });
    handlers['*'](follow('a'));
    handlers['*'](follow('b'));
    expect(volumes).toEqual([1]);
    expect(elements['alert-title'].textContent).toBe('a followed!');
    vi.advanceTimersByTime(5300);
    expect(elements['alert-title'].textContent).toBe('b followed!');
    vi.advanceTimersByTime(5300);
    expect(elements['alert-box'].classList.contains('hidden')).toBe(true);
  });
});
