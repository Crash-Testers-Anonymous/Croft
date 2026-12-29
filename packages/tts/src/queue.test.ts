import type { OutboundCommand } from '@streamtool/shared';
import { describe, expect, it, vi } from 'vitest';
import { handleCommand } from './commands.js';
import {
  PlaybackQueue,
  type PlaybackQueueDeps,
  type QueueItem,
  type ResolvedAudio,
} from './queue.js';

function resolvedAudio(overrides: Partial<ResolvedAudio> = {}): ResolvedAudio {
  // Long enough that a polling `vi.waitFor` (default 50ms interval) reliably observes the
  // "currently playing" state before it finishes — a short duration here is a flaky-test trap,
  // not a queue bug: the item really does transition to `current` immediately, it just doesn't
  // stay there long enough for a coarse poll to catch it.
  return { url: '/audio/x.mp3', contentType: 'audio/mpeg', durationMs: 300, ...overrides };
}

function makeDeps(overrides: Partial<PlaybackQueueDeps> = {}): {
  deps: PlaybackQueueDeps;
  history: QueueItem[];
} {
  const history: QueueItem[] = [];
  const deps: PlaybackQueueDeps = {
    resolveAudio: async () => resolvedAudio(),
    onHistory: (item) => history.push(item),
    onUpdate: () => {},
    ackGraceMs: 0, // the grace for a player's ack would only slow the timer-driven tests
    ...overrides,
  };
  return { deps, history };
}

describe('PlaybackQueue', () => {
  it('removes everything of one viewer, whatever is playing or waiting', async () => {
    const { deps } = makeDeps({ resolveAudio: async () => resolvedAudio({ durationMs: 60_000 }) });
    const removed: unknown[] = [];
    const queue = new PlaybackQueue({ ...deps, onRemoved: (i) => removed.push(i.payload.n) });
    const by = (userId: string) => ({ platform: 'twitch', userId });
    queue.enqueue('tts', 'chat', { n: 1, ...by('bad') });
    await vi.waitFor(() => expect(queue.getState().current?.item.payload.n).toBe(1));
    queue.enqueue('tts', 'chat', { n: 2, ...by('bad') });
    queue.enqueue('media', 'chat', { n: 3, from: by('bad') });
    queue.enqueue('tts', 'chat', { n: 4, ...by('good') });
    queue.enqueue('tts', 'chat', { n: 5 });

    const command = { target: 'tts', type: 'viewer.remove', payload: by('bad') };
    handleCommand(command as OutboundCommand, queue);

    await vi.waitFor(() => expect(queue.getState().current?.item.payload.n).toBe(4));
    expect(queue.getState().pending.map((i) => i.payload.n)).toEqual([5]);
    expect(removed).toEqual([2, 3]);

    // Later ones are not even queued.
    const speak = { target: 'tts', type: 'tts.speak', payload: { text: 'x', from: by('bad') } };
    handleCommand(speak as OutboundCommand, queue);
    expect(queue.getState().pending).toHaveLength(1);
  });

  it('enqueues and plays a single item through to completion', async () => {
    const { deps, history } = makeDeps();
    const queue = new PlaybackQueue(deps);

    queue.enqueue('tts', 'chat', { text: 'hello' });

    await vi.waitFor(() => expect(queue.getState().current?.item.type).toBe('tts'));
    expect(queue.getState().pending).toEqual([]);

    await vi.waitFor(() => expect(queue.getState().current).toBeNull());
    expect(history).toHaveLength(1);
    expect(history[0].type).toBe('tts');
  });

  it('orders pending items by priority (alert > event > chat), FIFO within a tier', () => {
    const { deps } = makeDeps({
      // Never resolves, so nothing starts playing and `pending` reflects insertion/priority order.
      resolveAudio: () => new Promise<ResolvedAudio>(() => {}),
    });
    const queue = new PlaybackQueue(deps);

    queue.enqueue('tts', 'chat', { n: 1 });
    queue.enqueue('sfx', 'alert', { n: 2 });
    queue.enqueue('media', 'event', { n: 3 });
    queue.enqueue('tts', 'chat', { n: 4 });
    queue.enqueue('sfx', 'alert', { n: 5 });

    // The first chat item (n:1) was shifted off into "resolving" immediately since the queue was
    // idle; the rest reflect priority order (alert < event < chat) among what's left pending.
    const pending = queue.getState().pending.map((i) => i.payload.n);
    expect(pending).toEqual([2, 5, 3, 4]);
  });

  it('plays higher-priority items before lower-priority ones enqueued earlier', async () => {
    const played: unknown[] = [];
    const { deps } = makeDeps({
      resolveAudio: async (item) => {
        played.push(item.payload.n);
        return resolvedAudio({ durationMs: 5 });
      },
    });
    const queue = new PlaybackQueue(deps);

    queue.enqueue('tts', 'chat', { n: 1 });
    queue.enqueue('sfx', 'alert', { n: 2 });
    queue.enqueue('media', 'event', { n: 3 });

    await vi.waitFor(() => expect(played).toEqual([1, 2, 3]), { timeout: 1000 });
    // n:1 was already resolving before n:2/n:3 arrived (queue was idle), so it plays first;
    // after that, alert (n:2) outranks event (n:3).
    await vi.waitFor(() => expect(queue.getState().current).toBeNull(), { timeout: 1000 });
  });

  it('drops the oldest lowest-priority item once maxPending is exceeded', () => {
    const dropped: unknown[] = [];
    const { deps } = makeDeps({
      resolveAudio: () => new Promise<ResolvedAudio>(() => {}),
      onDropped: (item) => dropped.push(item.payload.n),
      maxPending: 2,
    });
    const queue = new PlaybackQueue(deps);

    queue.enqueue('tts', 'chat', { n: 1 }); // starts resolving immediately (queue idle)
    queue.enqueue('tts', 'chat', { n: 2 });
    queue.enqueue('tts', 'chat', { n: 3 });
    queue.enqueue('tts', 'chat', { n: 4 }); // pending is now [2,3,4], over the cap of 2 -> drop oldest (n:2)

    expect(dropped).toEqual([2]);
    expect(queue.getState().pending.map((i) => i.payload.n)).toEqual([3, 4]);
    expect(queue.getState().droppedCount).toBe(1);
  });

  it('a failed resolveAudio skips the item (no history entry) and moves on to the next', async () => {
    const { deps, history } = makeDeps({
      resolveAudio: async (item) => {
        if (item.payload.n === 1) throw new Error('synth failed');
        return resolvedAudio({ durationMs: 5 });
      },
    });
    const errors: Array<{ n: unknown }> = [];
    deps.onError = (item, _err) => errors.push({ n: item.payload.n });
    const queue = new PlaybackQueue(deps);

    queue.enqueue('tts', 'chat', { n: 1 });
    queue.enqueue('tts', 'chat', { n: 2 });

    await vi.waitFor(() => expect(errors).toHaveLength(1), { timeout: 1000 });
    expect(errors[0].n).toBe(1);
    await vi.waitFor(() => expect(history.map((i) => i.payload.n)).toEqual([2]), {
      timeout: 1000,
    });
  });

  it('remove() drops a pending item and reports true; reports false for an unknown id', () => {
    const { deps } = makeDeps({
      resolveAudio: () => new Promise<ResolvedAudio>(() => {}),
    });
    const queue = new PlaybackQueue(deps);

    queue.enqueue('tts', 'chat', { n: 1 }); // starts resolving
    const second = queue.enqueue('tts', 'chat', { n: 2 }); // stays pending

    expect(queue.remove(second.id)).toBe(true);
    expect(queue.getState().pending).toEqual([]);
    expect(queue.remove('does-not-exist')).toBe(false);
  });

  describe('waitForIdle (graceful-shutdown drain)', () => {
    it('resolves immediately when the queue has nothing playing or resolving', async () => {
      const { deps } = makeDeps();
      const queue = new PlaybackQueue(deps);

      await expect(queue.waitForIdle()).resolves.toBeUndefined();
    });

    it('waits for an in-flight resolveAudio() call to finish before resolving', async () => {
      let releaseResolve: (() => void) | null = null;
      const { deps } = makeDeps({
        resolveAudio: () =>
          new Promise<ResolvedAudio>((resolve) => {
            releaseResolve = () => resolve(resolvedAudio({ durationMs: 5 }));
          }),
      });
      const queue = new PlaybackQueue(deps);
      queue.enqueue('tts', 'chat', { n: 1 });

      await vi.waitFor(() => expect(releaseResolve).not.toBeNull());

      let idleResolved = false;
      const idle = queue.waitForIdle().then(() => {
        idleResolved = true;
      });

      // Still resolving — waitForIdle must not have settled yet.
      await new Promise((r) => setTimeout(r, 20));
      expect(idleResolved).toBe(false);

      (releaseResolve as unknown as () => void)();
      await idle;
      expect(idleResolved).toBe(true);
    });

    it('waits for the currently-playing item to finish before resolving', async () => {
      const { deps } = makeDeps({
        resolveAudio: async () => resolvedAudio({ durationMs: 50 }),
      });
      const queue = new PlaybackQueue(deps);
      queue.enqueue('tts', 'chat', { n: 1 });

      await vi.waitFor(() => expect(queue.getState().current).not.toBeNull());

      await expect(queue.waitForIdle()).resolves.toBeUndefined();
      expect(queue.getState().current).toBeNull();
    });

    it('does not wait on later auto-advanced items, only the one already in flight when called', async () => {
      const { deps } = makeDeps({
        resolveAudio: async () => resolvedAudio({ durationMs: 300 }),
      });
      const queue = new PlaybackQueue(deps);
      queue.enqueue('tts', 'chat', { n: 1 }); // starts resolving/playing immediately
      queue.enqueue('tts', 'chat', { n: 2 }); // stays pending behind it

      await vi.waitFor(() => expect(queue.getState().current?.item.payload.n).toBe(1));

      const idle = queue.waitForIdle();
      // item 1's 300ms playback is well underway when this fires — waitForIdle must have
      // returned as soon as item 1 finished, not waited for item 2 (which auto-starts right
      // after) to also finish its own 300ms.
      await idle;
      expect(queue.getState().current?.item.payload.n).toBe(2);
    });
  });

  describe('ack', () => {
    it('advances on the ack of the current item and ignores stale ids', async () => {
      const { deps } = makeDeps({
        resolveAudio: async () => resolvedAudio({ durationMs: 10_000 }),
      });
      const queue = new PlaybackQueue(deps);
      const first = queue.enqueue('tts', 'chat', { n: 1 });
      queue.enqueue('tts', 'chat', { n: 2 });
      await vi.waitFor(() => expect(queue.getState().current?.item.payload.n).toBe(1));

      expect(queue.ack('nope')).toBe(false);
      expect(queue.ack(first.id)).toBe(true);
      await vi.waitFor(() => expect(queue.getState().current?.item.payload.n).toBe(2));
      expect(queue.ack(first.id)).toBe(false);
      expect(queue.getState().current?.item.payload.n).toBe(2);
      queue.skip();
    });
  });
});
