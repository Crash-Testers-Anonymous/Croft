import type { OutboundCommand } from '@streamtool/shared';
import { describe, expect, it, vi } from 'vitest';
import { handleCommand } from './commands.js';
import type { PlaybackQueue } from './queue.js';

function fakeQueue() {
  return {
    enqueue: vi.fn(),
    skip: vi.fn(),
  } as unknown as PlaybackQueue & {
    enqueue: ReturnType<typeof vi.fn>;
    skip: ReturnType<typeof vi.fn>;
  };
}

describe('tts handleCommand', () => {
  it("queue.skip calls queue.skip() (the same method the dashboard's Skip button and POST /queue/skip already use)", () => {
    const queue = fakeQueue();
    handleCommand({ target: 'tts', type: 'queue.skip', payload: {} } as OutboundCommand, queue);
    expect(queue.skip).toHaveBeenCalledTimes(1);
    expect(queue.enqueue).not.toHaveBeenCalled();
  });

  it('media.play enqueues a valid YouTube URL as a "media" item', () => {
    const queue = fakeQueue();
    handleCommand(
      {
        target: 'tts',
        type: 'media.play',
        payload: { url: 'https://www.youtube.com/watch?v=abc123' },
      } as OutboundCommand,
      queue,
    );
    expect(queue.enqueue).toHaveBeenCalledWith('media', 'event', {
      url: 'https://www.youtube.com/watch?v=abc123',
    });
  });

  it('media.play drops a non-YouTube URL without enqueuing (and without throwing)', () => {
    const queue = fakeQueue();
    handleCommand(
      {
        target: 'tts',
        type: 'media.play',
        payload: { url: 'https://example.com/video' },
      } as OutboundCommand,
      queue,
    );
    expect(queue.enqueue).not.toHaveBeenCalled();
  });

  it('ignores an unrecognized command type instead of throwing', () => {
    const queue = fakeQueue();
    handleCommand(
      { target: 'tts', type: 'totally.unknown', payload: {} } as OutboundCommand,
      queue,
    );
    expect(queue.skip).not.toHaveBeenCalled();
    expect(queue.enqueue).not.toHaveBeenCalled();
  });
});
