/**
 * Consumes OutboundCommands core dispatches with target: 'tts' — tts.speak,
 * sfx.play, media.play (see packages/core/src/plugins/dispatch.ts).
 */
import { COMMANDS_CHANNEL, type OutboundCommand } from '@streamtool/shared';
import type { Redis } from 'ioredis';
import { isValidYoutubeUrl } from './media.js';
import type { PlaybackQueue, QueuePriority } from './queue.js';

export function subscribeToCommands(subscriber: Redis, queue: PlaybackQueue): void {
  subscriber.subscribe(COMMANDS_CHANNEL, (err) => {
    if (err) console.error('[tts] failed to subscribe to commands channel:', err);
  });
  subscriber.on('message', (channel, message) => {
    if (channel !== COMMANDS_CHANNEL) return;
    let command: OutboundCommand;
    try {
      const parsed = JSON.parse(message);
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return;
      command = parsed;
    } catch {
      return;
    }
    if (command.target !== 'tts') return;
    handleCommand(command, queue);
  });
}

function isQueuePriority(value: unknown): value is QueuePriority {
  return value === 'alert' || value === 'event' || value === 'chat';
}

function handleCommand(command: OutboundCommand, queue: PlaybackQueue): void {
  const { type, payload } = command;
  const priority = isQueuePriority(payload.priority) ? payload.priority : defaultPriorityFor(type);

  switch (type) {
    case 'tts.speak': {
      const text = String(payload.text ?? '').trim();
      if (!text) {
        console.warn('[tts] tts.speak dropped — empty text');
        return;
      }
      queue.enqueue('tts', priority, payload);
      return;
    }
    case 'sfx.play': {
      if (!payload.sfxId) {
        console.warn('[tts] sfx.play dropped — missing payload.sfxId');
        return;
      }
      queue.enqueue('sfx', priority, payload);
      return;
    }
    case 'media.play': {
      const url = String(payload.url ?? '');
      if (!isValidYoutubeUrl(url)) {
        console.warn(`[tts] media.play dropped — not a YouTube URL: ${url}`);
        return;
      }
      queue.enqueue('media', priority, payload);
      return;
    }
    default:
      console.warn(`[tts] unhandled command type "${type}"`);
  }
}

/** alerts (SFX) rank highest; TTS speak and media default to "event" tier — chat TTS never goes through this path (see chat-tts.ts). */
function defaultPriorityFor(type: string): QueuePriority {
  return type === 'sfx.play' ? 'alert' : 'event';
}
