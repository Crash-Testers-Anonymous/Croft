/**
 * Shared Persona/StreamEvent fixture builders for ai package unit tests — kept here (not
 * exported from src) since it's test-only convenience, not production code.
 */
import type { StreamEvent } from '@streamtool/shared';
import type { Persona } from './repo.js';
import type { TriggerConfig } from './types.js';

export function fakePersona(
  overrides: Omit<Partial<Persona>, 'triggerConfig'> & {
    triggerConfig?: TriggerConfig | null;
  } = {},
): Persona {
  return {
    id: 1,
    name: 'TestBot',
    avatarUrl: null,
    systemPrompt: 'You are a helpful stream bot.',
    ollamaModel: 'llama3',
    voiceProfileId: null,
    memoryScope: 'session',
    triggerConfig: null,
    cooldownMs: 0,
    moodModifiers: null,
    enabled: true,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  } as Persona;
}

export function fakeEvent(overrides: Partial<StreamEvent> = {}): StreamEvent {
  return {
    id: 'evt-1',
    timestamp: new Date().toISOString(),
    platform: 'twitch',
    type: 'chat.message',
    source: { userId: 'u1', username: 'someviewer', displayName: 'SomeViewer' },
    data: {},
    ...overrides,
  };
}
