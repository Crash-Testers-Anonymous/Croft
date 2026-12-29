/** The toy and canvas overlay scripts, run against a small fake page. */
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';

type Handler = (event: { data: Record<string, unknown> }) => void;

function page(overlay: string) {
  const on: Record<string, Handler> = {};
  let settings: (s: Record<string, unknown>) => void = () => {};
  const timers: (() => void)[] = [];
  const painted: string[] = [];
  const posts: { url: string; body?: string; answer: (body: unknown) => void }[] = [];
  const ctx: Record<string, unknown> = new Proxy({ fillStyle: '' } as Record<string, unknown>, {
    get: (target, name: string) =>
      name in target
        ? target[name]
        : () => {
            if (name === 'fillRect') painted.push(String(target.fillStyle));
          },
  });
  const element = () => ({
    append() {},
    appendChild() {},
    remove() {},
    getContext: () => ctx,
    style: {},
  });
  const script = readFileSync(
    new URL(`../public/overlays/${overlay}/script.js`, import.meta.url),
    'utf8',
  );
  runInNewContext(script, {
    window: {
      location: { search: '?token=t' },
      innerWidth: 640,
      innerHeight: 360,
      addEventListener() {},
    },
    document: { getElementById: element, createElement: element },
    console,
    setTimeout: (fn: () => void) => timers.push(fn),
    streamtool: {
      theme: { primary: '#38bdf8', secondary: '#6366f1', accent: '#fbbf24', dark: '#0f172a' },
      on: (type: string, handler: Handler) => {
        on[type] = handler;
      },
      settings: (cb: typeof settings) => {
        settings = cb;
      },
    },
    fetch: (url: string, init?: { body?: string }) =>
      new Promise((resolve) => {
        posts.push({
          url,
          body: init?.body,
          answer: (body) => resolve({ ok: true, json: async () => body }),
        });
      }),
  });
  return { on, settings: (s = {}) => settings(s), timers, painted, posts };
}

const flush = () => new Promise((resolve) => setImmediate(resolve));

describe('screen-toys overlay', () => {
  it('asks for the OBS part only when a queued toy starts', () => {
    const overlay = page('screen-toys');
    overlay.on['toy.play']({ data: { toy: 'wasted', seconds: 3 } });
    overlay.on['toy.play']({ data: { toy: 'wasted', seconds: 3, id: 'second' } });
    expect(overlay.posts).toHaveLength(0);
    overlay.timers.shift()?.();
    expect(overlay.posts).toMatchObject([
      { url: '/overlays/screen-toys/started?token=t', body: '{"id":"second"}' },
    ]);
  });
});

describe('pixel-canvas overlay', () => {
  const snapshot = { width: 32, height: 18, pixels: [{ x: 0, y: 0, colour: '#000001' }] };

  it('loads once while viewers keep painting, and keeps what they painted', async () => {
    const overlay = page('pixel-canvas');
    overlay.settings();
    overlay.on['pixel.set']({ data: { x: 1, y: 1, colour: '#000002' } });
    overlay.painted.length = 0;
    overlay.posts[0].answer(snapshot);
    await vi.waitFor(() => expect(overlay.painted).toContain('#000001'));
    expect(overlay.painted).toContain('#000002');
    await flush();
    expect(overlay.posts).toHaveLength(1);
  });

  it('does not bring back what was cleared while loading', async () => {
    const overlay = page('pixel-canvas');
    overlay.settings();
    overlay.on['pixel.clear']({ data: {} });
    overlay.on['pixel.set']({ data: { x: 1, y: 1, colour: '#000002' } });
    overlay.painted.length = 0;
    overlay.posts[0].answer(snapshot);
    await flush();
    await flush();
    expect(overlay.painted).toContain('#000002');
    expect(overlay.painted).not.toContain('#000001');
  });
});
