/** The media-request overlay: requests wait for each other, and one that cannot play is passed over. */
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { expect, it } from 'vitest';

const script = readFileSync(
  new URL('../public/overlays/media-request/script.js', import.meta.url),
  'utf8',
);

function page() {
  const played: string[] = [];
  const on: Record<string, (event: { data?: unknown }) => void> = {};
  let hidden = true;
  let events: Record<string, (event?: { data: number }) => void> = {};
  const classList = {
    add: () => {
      hidden = true;
    },
    remove: () => {
      hidden = false;
    },
  };
  const YT = {
    PlayerState: { ENDED: 0 },
    Player: class {
      constructor(_id: string, options: { events: typeof events }) {
        events = options.events;
      }
      loadVideoById(id: string) {
        played.push(id);
      }
      playVideo() {}
      stopVideo() {}
    },
  };
  runInNewContext(script, {
    window: { YT },
    YT,
    document: { getElementById: () => ({ classList, textContent: '' }) },
    streamtool: {
      on: (type: string, handler: (event: { data?: unknown }) => void) => {
        on[type] = handler;
      },
    },
  });
  events.onReady();
  const request = (id: string) => on['media.play']({ data: { url: `https://youtu.be/${id}` } });
  return {
    played,
    request,
    skip: () => on['media.skip']({}),
    ended: () => events.onStateChange({ data: 0 }),
    failed: () => events.onError(),
    isHidden: () => hidden,
  };
}

it('plays one request after the other', () => {
  const overlay = page();
  for (const id of ['aaaaaaaaaaa', 'bbbbbbbbbbb', 'ccccccccccc']) overlay.request(id);
  expect(overlay.played).toEqual(['aaaaaaaaaaa']); // the others did not cut it off
  overlay.ended();
  overlay.failed(); // b is private: on to c
  expect(overlay.played).toEqual(['aaaaaaaaaaa', 'bbbbbbbbbbb', 'ccccccccccc']);
  overlay.skip();
  expect(overlay.isHidden()).toBe(true);
  overlay.request('ddddddddddd');
  expect(overlay.played.at(-1)).toBe('ddddddddddd');
});
