import type { EventType } from '@streamtool/shared';
import { describe, expect, it } from 'vitest';
import { isLoggableEvent, LOGGED_EVENT_TYPES } from './event-log.js';

describe('isLoggableEvent', () => {
  it('logs community/financial/moderation events that belong in the events table', () => {
    const shouldLog: EventType[] = [
      'follow',
      'subscribe',
      'subscribe.gift',
      'cheer',
      'superchat',
      'gift',
      'donation',
      'raid',
      'host',
      'redeem',
      'ban',
      'timeout',
      'unban',
      'prediction.begin',
      'hypetrain.begin',
      'kofi.donation',
    ];
    for (const type of shouldLog) {
      expect(isLoggableEvent(type)).toBe(true);
    }
  });

  it('excludes chat message types — those are logged separately to chat_messages', () => {
    expect(isLoggableEvent('chat.message')).toBe(false);
    expect(isLoggableEvent('chat.command')).toBe(false);
  });

  it('excludes high-frequency presence/telemetry churn that would flood the event log', () => {
    const excluded: EventType[] = [
      'viewer.join',
      'viewer.leave',
      'viewer.count',
      'watchtime.tick',
      'heartrate.update',
      'points.awarded',
    ];
    for (const type of excluded) {
      expect(isLoggableEvent(type)).toBe(false);
    }
  });

  it('excludes raw third-party integration passthroughs', () => {
    const excluded: EventType[] = [
      'obs.scene.change',
      'vtubestudio.model.change',
      'osc.message',
      'midi.note',
      'midi.cc',
      'websocket.client.message',
      'http.poll.change',
      'discord.message',
    ];
    for (const type of excluded) {
      expect(isLoggableEvent(type)).toBe(false);
    }
  });

  it('LOGGED_EVENT_TYPES and isLoggableEvent agree on every entry', () => {
    for (const type of LOGGED_EVENT_TYPES) {
      expect(isLoggableEvent(type)).toBe(true);
    }
  });
});
