/**
 * Consumes OutboundCommands core dispatches with target: 'tts' — tts.speak,
 * sfx.play, media.play (see packages/core/src/plugins/dispatch.ts).
 */
import { COMMANDS_CHANNEL, createLogger, type OutboundCommand } from '@streamtool/shared';
import type { Redis } from 'ioredis';
import { isValidYoutubeUrl } from './media.js';
import { isTtsPaused, setTtsPaused } from './pause-gate.js';
import type { PlaybackQueue, QueuePriority } from './queue.js';
import { isRemoved, markRemoved } from './removed-viewers.js';

const log = createLogger('tts');

export function subscribeToCommands(subscriber: Redis, queue: PlaybackQueue): void {
  subscriber.subscribe(COMMANDS_CHANNEL, (err) => {
    if (err) log.error('failed to subscribe to commands channel', { error: err });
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

export function handleCommand(command: OutboundCommand, queue: PlaybackQueue): void {
  const { type, payload } = command;
  const priority = isQueuePriority(payload.priority) ? payload.priority : defaultPriorityFor(type);

  if (isTtsPaused() && (type === 'tts.speak' || type === 'sfx.play' || type === 'media.play')) {
    log.info('dropped while paused', { commandType: type });
    return;
  }

  // What an action or a song request asked for, on behalf of a removed viewer.
  if (type !== 'viewer.remove' && isRemoved(payload)) return;

  switch (type) {
    case 'tts.pause': {
      setTtsPaused(payload.paused === true, queue);
      return;
    }
    case 'tts.speak': {
      const text = String(payload.text ?? '').trim();
      if (!text) {
        log.warn('tts.speak dropped — empty text');
        return;
      }
      queue.enqueue('tts', priority, payload);
      return;
    }
    case 'sfx.play': {
      if (!payload.sfxId) {
        log.warn('sfx.play dropped — missing payload.sfxId');
        return;
      }
      queue.enqueue('sfx', priority, payload);
      return;
    }
    case 'media.play': {
      const url = String(payload.url ?? '');
      if (!isValidYoutubeUrl(url)) {
        log.warn('media.play dropped — not a YouTube URL', { url });
        return;
      }
      queue.enqueue('media', priority, payload);
      return;
    }
    // Skips whatever's CURRENTLY PLAYING regardless of type (tts/sfx/media) — the queue has no
    // separate "skip only if it's a song" concept, same as the existing POST /queue/skip REST
    // endpoint (tts/http.ts) this reuses queue.skip() from. Good enough for !skipsong's actual
    // use case (get an unwanted song request off the air) since a song and a TTS/SFX line never
    // play concurrently — this is a single sequenced queue by design.
    case 'viewer.remove': {
      markRemoved(payload);
      queue.removeWhere((item) => isRemoved(item.payload));
      return;
    }
    case 'queue.skip': {
      queue.skip();
      return;
    }
    default:
      log.warn('unhandled command type', { commandType: type });
  }
}

/** alerts (SFX) rank highest; TTS speak and media default to "event" tier — chat TTS never goes through this path (see chat-tts.ts). */
function defaultPriorityFor(type: string): QueuePriority {
  return type === 'sfx.play' ? 'alert' : 'event';
}
