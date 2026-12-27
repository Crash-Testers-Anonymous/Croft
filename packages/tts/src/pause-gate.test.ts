import { afterEach, describe, expect, it, vi } from 'vitest';
import { handleCommand } from './commands.js';
import { isTtsPaused, setTtsPaused } from './pause-gate.js';
import { PlaybackQueue } from './queue.js';

function makeQueue() {
  return new PlaybackQueue({
    resolveAudio: () => new Promise(() => {}),
    onHistory: () => {},
    onUpdate: () => {},
  });
}

describe('TTS pause gate', () => {
  afterEach(() => setTtsPaused(false, makeQueue()));

  it('empties the queue and accepts nothing until lifted', () => {
    const queue = makeQueue();
    queue.enqueue('tts', 'chat', { text: 'a' });
    queue.enqueue('tts', 'chat', { text: 'b' });
    const skip = vi.spyOn(queue, 'skip');

    handleCommand({ target: 'tts', type: 'tts.pause', payload: { paused: true } }, queue);
    expect(isTtsPaused()).toBe(true);
    expect(queue.getState().pending).toEqual([]);
    expect(skip).toHaveBeenCalled();

    handleCommand({ target: 'tts', type: 'tts.speak', payload: { text: 'hate' } }, queue);
    expect(queue.getState().pending).toEqual([]);

    handleCommand({ target: 'tts', type: 'tts.pause', payload: { paused: false } }, queue);
    handleCommand({ target: 'tts', type: 'tts.speak', payload: { text: 'hi' } }, queue);
    expect(queue.getState().pending).toHaveLength(1);
  });
});
