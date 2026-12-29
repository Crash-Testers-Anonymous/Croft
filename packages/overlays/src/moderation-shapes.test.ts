/** Every overlay that shows chat takes it down for the removals the connectors really publish. */
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { BUILTIN_EVENT_TYPES } from './registry.js';

const SHAPES = [
  ['twitch message', { platform: 'twitch', type: 'message.delete', data: { messageId: 'm1' } }],
  [
    'YouTube message',
    { platform: 'youtube', type: 'message.delete', data: { deletedMessageId: 'm1' } },
  ],
  ['timeout', { platform: 'twitch', type: 'timeout', data: { durationSeconds: 60 } }],
  ['ban', { platform: 'youtube', type: 'ban', data: { banType: 'permanent' } }],
  ['/clear', { platform: 'twitch', type: 'chat.clear', data: {} }],
] as const;

it('every chat overlay hears every removal', () => {
  const types = ['message.delete', 'ban', 'timeout', 'chat.clear'];
  for (const name of ['chat-box', 'chat-box-horizontal', 'highlight', 'captions', 'screens']) {
    expect(BUILTIN_EVENT_TYPES[name], name).toEqual(expect.arrayContaining(types));
  }
});

function captions() {
  const on: Record<string, (event: unknown) => void> = {};
  const element = () => {
    const children: { remove(): void }[] = [];
    const el = {
      children,
      dataset: {} as Record<string, string>,
      style: { setProperty() {} },
      classList: { add() {}, remove() {}, toggle() {} },
      get firstChild() {
        return children[0];
      },
      appendChild(child: { remove(): void }) {
        children.push(child);
        child.remove = () => {
          children.splice(children.indexOf(child), 1);
        };
      },
      remove() {},
    };
    return el;
  };
  const byId: Record<string, ReturnType<typeof element>> = {};
  runInNewContext(readFileSync('packages/overlays/public/overlays/captions/script.js', 'utf8'), {
    window: { location: { search: '' } },
    document: {
      getElementById: (id: string) => {
        byId[id] ??= element();
        return byId[id];
      },
      createElement: element,
      createTextNode: element,
      body: element(),
      documentElement: element(),
    },
    URLSearchParams,
    setTimeout: () => 0,
    clearTimeout() {},
    streamtool: {
      theme: { primary: '#38bdf8', secondary: '#6366f1', accent: '#fbbf24', dark: '#0f172a' },
      on: (type: string, handler: (event: unknown) => void) => {
        on[type] = handler;
      },
      settings: (cb: (s: Record<string, unknown>) => void) => cb({ showChat: true, lines: 5 }),
    },
  });
  return { on, lines: () => Object.values(byId).flatMap((el) => el.children).length };
}

describe('captions overlay', () => {
  it.each(SHAPES)('removes a translation: %s', (_name, removal) => {
    const page = captions();
    const { platform } = removal;
    const shown = { platform, userId: 'u1', messageId: 'm1', name: 'A', translation: 'hello' };

    page.on['captions.chat']({ data: shown });
    expect(page.lines()).toBe(1);
    const other = { userId: 'someone-else' };
    if (removal.type === 'ban' || removal.type === 'timeout') {
      page.on[removal.type]({ ...removal, source: other });
      expect(page.lines()).toBe(1);
    }
    page.on[removal.type]({ ...removal, source: { userId: 'u1' } });
    expect(page.lines()).toBe(0);
  });
});
