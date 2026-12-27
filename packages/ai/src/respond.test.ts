import type { Database } from '@streamtool/db';
import type { OutboundCommand } from '@streamtool/shared';
import type { Redis } from 'ioredis';
import { describe, expect, it, vi } from 'vitest';
import { MAX_PROMPT_CHARS } from './config.js';
import type { ChatEngine } from './engines/index.js';
import * as memoryScope from './memory-scope.js';
import * as mood from './mood.js';
import * as redis from './redis.js';
import * as repo from './repo.js';
import {
  CONNECTOR_BY_PLATFORM,
  dispatchReply,
  generateOnly,
  type RespondDeps,
  respondWithMemory,
} from './respond.js';
import { fakePersona } from './test-helpers.js';

function fakeEngine(chatImpl: ChatEngine['chat'] = vi.fn().mockResolvedValue('reply')): ChatEngine {
  return { checkHealth: vi.fn(), chat: chatImpl };
}

function fakeDeps(engine: ChatEngine = fakeEngine()): RespondDeps {
  return { db: {} as Database, publisher: {} as Redis, engine };
}

describe('respondWithMemory', () => {
  it('loads memory, sends system+history+user messages, and appends the exchange back', async () => {
    vi.spyOn(memoryScope, 'resolveScopeKey').mockReturnValue('scope-key');
    vi.spyOn(repo, 'loadMemory').mockResolvedValue([
      { role: 'user', content: 'earlier message' },
      { role: 'assistant', content: 'earlier reply' },
    ]);
    const appendMemory = vi.spyOn(repo, 'appendMemory').mockResolvedValue();
    const chat = vi.fn().mockResolvedValue('a fresh reply');
    const persona = fakePersona({ systemPrompt: 'Be nice.', ollamaModel: 'llama3' });

    const reply = await respondWithMemory(
      fakeDeps(fakeEngine(chat)),
      persona,
      'new message',
      { userId: 'u1', username: 'v1', displayName: 'V1' },
      'session-1',
    );

    expect(reply).toBe('a fresh reply');
    expect(chat).toHaveBeenCalledWith('llama3', [
      { role: 'system', content: 'Be nice.' },
      { role: 'user', content: 'earlier message' },
      { role: 'assistant', content: 'earlier reply' },
      { role: 'user', content: 'new message' },
    ]);
    expect(appendMemory).toHaveBeenCalledWith(expect.anything(), persona.id, 'scope-key', [
      { role: 'user', content: 'new message' },
      { role: 'assistant', content: 'a fresh reply' },
    ]);
  });

  it('caps the user text length before sending to the engine', async () => {
    vi.spyOn(memoryScope, 'resolveScopeKey').mockReturnValue('scope-key');
    vi.spyOn(repo, 'loadMemory').mockResolvedValue([]);
    vi.spyOn(repo, 'appendMemory').mockResolvedValue();
    const chat = vi.fn().mockResolvedValue('ok');
    const longText = 'x'.repeat(MAX_PROMPT_CHARS + 500);

    await respondWithMemory(
      fakeDeps(fakeEngine(chat)),
      fakePersona(),
      longText,
      { userId: 'u1', username: 'v1', displayName: 'V1' },
      'session-1',
    );

    const messages = chat.mock.calls[0][1];
    const userMessage = messages.at(-1);
    expect(userMessage.content.length).toBeLessThan(longText.length);
    expect(userMessage.content.endsWith('[...truncated]')).toBe(true);
  });

  it('appends a mood system-prompt suffix and uses a mood model override when active', async () => {
    vi.spyOn(memoryScope, 'resolveScopeKey').mockReturnValue('scope-key');
    vi.spyOn(repo, 'loadMemory').mockResolvedValue([]);
    vi.spyOn(repo, 'appendMemory').mockResolvedValue();
    vi.spyOn(mood, 'getMoodPromptAppend').mockReturnValue('Extra hype mode!');
    vi.spyOn(mood, 'getMoodModelOverride').mockReturnValue('hype-model');
    const chat = vi.fn().mockResolvedValue('ok');
    const persona = fakePersona({ systemPrompt: 'Base prompt.', ollamaModel: 'default-model' });

    await respondWithMemory(
      fakeDeps(fakeEngine(chat)),
      persona,
      'hi',
      { userId: 'u1', username: 'v1', displayName: 'V1' },
      'session-1',
    );

    expect(chat).toHaveBeenCalledWith('hype-model', [
      { role: 'system', content: 'Base prompt.\n\nExtra hype mode!' },
      { role: 'user', content: 'hi' },
    ]);
  });
});

describe('generateOnly', () => {
  it('sends only a system+user message with no memory read/write', async () => {
    vi.spyOn(mood, 'getMoodPromptAppend').mockReturnValue(undefined);
    vi.spyOn(mood, 'getMoodModelOverride').mockReturnValue(undefined);
    const loadMemory = vi.spyOn(repo, 'loadMemory');
    const appendMemory = vi.spyOn(repo, 'appendMemory');
    const chat = vi.fn().mockResolvedValue('one-off reply');
    const persona = fakePersona({ systemPrompt: 'Classify this.', ollamaModel: 'model-x' });

    const result = await generateOnly(fakeDeps(fakeEngine(chat)), persona, 'classify me');

    expect(result).toBe('one-off reply');
    expect(chat).toHaveBeenCalledWith('model-x', [
      { role: 'system', content: 'Classify this.' },
      { role: 'user', content: 'classify me' },
    ]);
    expect(loadMemory).not.toHaveBeenCalled();
    expect(appendMemory).not.toHaveBeenCalled();
  });
});

describe('dispatchReply', () => {
  it('does nothing when triggerConfig has neither respondInChat nor speak', async () => {
    const publishCommand = vi.spyOn(redis, 'publishCommand').mockResolvedValue();
    await dispatchReply({} as Redis, fakePersona({ triggerConfig: {} }), 'text', 'twitch');
    expect(publishCommand).not.toHaveBeenCalled();
  });

  it('dispatches a chat.send command to the mapped connector when respondInChat is set', async () => {
    const publishCommand = vi.spyOn(redis, 'publishCommand').mockResolvedValue();
    const persona = fakePersona({ triggerConfig: { respondInChat: true } });

    await dispatchReply({} as Redis, persona, 'hello chat', 'twitch');

    expect(publishCommand).toHaveBeenCalledWith(expect.anything(), {
      target: 'twitch',
      type: 'chat.send',
      payload: { text: 'hello chat', message: 'hello chat' },
    } satisfies OutboundCommand);
  });

  it('does not dispatch chat.send for a platform with no connector mapping', async () => {
    const publishCommand = vi.spyOn(redis, 'publishCommand').mockResolvedValue();
    const persona = fakePersona({ triggerConfig: { respondInChat: true } });

    await dispatchReply({} as Redis, persona, 'hi', 'internal' as never);

    expect(publishCommand).not.toHaveBeenCalled();
  });

  it('dispatches a tts.speak command when speak is set and a voiceProfileId exists', async () => {
    const publishCommand = vi.spyOn(redis, 'publishCommand').mockResolvedValue();
    const persona = fakePersona({
      triggerConfig: { speak: true },
      voiceProfileId: 'voice-1',
    });

    await dispatchReply({} as Redis, persona, 'speak this', 'twitch');

    expect(publishCommand).toHaveBeenCalledWith(expect.anything(), {
      target: 'tts',
      type: 'tts.speak',
      payload: { text: 'speak this', voiceProfileId: 'voice-1' },
    });
  });

  it('does not dispatch tts.speak when speak is set but no voiceProfileId is configured', async () => {
    const publishCommand = vi.spyOn(redis, 'publishCommand').mockResolvedValue();
    const persona = fakePersona({ triggerConfig: { speak: true }, voiceProfileId: null });

    await dispatchReply({} as Redis, persona, 'speak this', 'twitch');

    expect(publishCommand).not.toHaveBeenCalled();
  });

  it('dispatches both chat.send and tts.speak when both are configured', async () => {
    const publishCommand = vi.spyOn(redis, 'publishCommand').mockResolvedValue();
    const persona = fakePersona({
      triggerConfig: { respondInChat: true, speak: true },
      voiceProfileId: 'voice-2',
    });

    await dispatchReply({} as Redis, persona, 'both', 'youtube');

    expect(publishCommand).toHaveBeenCalledTimes(2);
  });

  it('maps every known platform to its connector target', () => {
    expect(CONNECTOR_BY_PLATFORM.twitch).toBe('twitch');
    expect(CONNECTOR_BY_PLATFORM.youtube).toBe('youtube');
    expect(CONNECTOR_BY_PLATFORM.tiktok).toBe('tiktok');
    expect(CONNECTOR_BY_PLATFORM.kick).toBe('kick');
    expect(CONNECTOR_BY_PLATFORM.discord).toBe('integrations');
  });
});
