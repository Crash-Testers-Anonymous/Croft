import type { OutboundCommand } from '@streamtool/shared';
import type { Redis } from 'ioredis';
import { describe, expect, it, vi } from 'vitest';
import { handleAiCommand } from './commands.js';
import * as redis from './redis.js';
import * as repo from './repo.js';
import type { RespondDeps } from './respond.js';
import * as respond from './respond.js';
import { fakePersona } from './test-helpers.js';

function fakeDeps(): RespondDeps {
  return {
    db: {} as RespondDeps['db'],
    publisher: {} as Redis,
    engine: { checkHealth: vi.fn(), chat: vi.fn() },
  };
}

function ollamaPromptCommand(payload: Record<string, unknown>): OutboundCommand {
  return { target: 'ai', type: 'ollama.prompt', payload };
}

describe('handleAiCommand', () => {
  it('ignores any command whose type is not ollama.prompt', async () => {
    const getPersona = vi.spyOn(repo, 'getPersona');
    await handleAiCommand(fakeDeps(), { target: 'ai', type: 'something.else', payload: {} });
    expect(getPersona).not.toHaveBeenCalled();
  });

  it('generates without memory and replies with the text when no scopeKey is given', async () => {
    vi.spyOn(repo, 'getPersona').mockResolvedValue(fakePersona({ id: 7, enabled: true }));
    const generateOnly = vi.spyOn(respond, 'generateOnly').mockResolvedValue('a generated reply');
    const respondWithMemory = vi.spyOn(respond, 'respondWithMemory');
    const publishCommand = vi.spyOn(redis, 'publishCommand').mockResolvedValue();

    await handleAiCommand(
      fakeDeps(),
      ollamaPromptCommand({ personaId: 7, prompt: 'hello', requestId: 'req-1' }),
    );

    expect(generateOnly).toHaveBeenCalledTimes(1);
    expect(respondWithMemory).not.toHaveBeenCalled();
    expect(publishCommand).toHaveBeenCalledWith(expect.anything(), {
      target: 'core',
      type: 'ollama.response',
      payload: { requestId: 'req-1', personaId: 7, text: 'a generated reply' },
    });
  });

  it('uses respondWithMemory when a scopeKey is given, with the fallback source when none is provided', async () => {
    vi.spyOn(repo, 'getPersona').mockResolvedValue(fakePersona({ id: 8 }));
    const respondWithMemory = vi
      .spyOn(respond, 'respondWithMemory')
      .mockResolvedValue('remembered reply');
    const publishCommand = vi.spyOn(redis, 'publishCommand').mockResolvedValue();

    await handleAiCommand(
      fakeDeps(),
      ollamaPromptCommand({ personaId: 8, prompt: 'hi again', scopeKey: 'scope-1' }),
    );

    expect(respondWithMemory).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ id: 8 }),
      'hi again',
      { userId: 'action-engine', username: 'action-engine', displayName: 'Action Engine' },
      'scope-1',
    );
    expect(publishCommand).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ payload: expect.objectContaining({ text: 'remembered reply' }) }),
    );
  });

  it('passes through an explicit source when given alongside scopeKey', async () => {
    vi.spyOn(repo, 'getPersona').mockResolvedValue(fakePersona({ id: 9 }));
    const respondWithMemory = vi.spyOn(respond, 'respondWithMemory').mockResolvedValue('ok');
    vi.spyOn(redis, 'publishCommand').mockResolvedValue();
    const source = { userId: 'u1', username: 'viewer1', displayName: 'Viewer One' };

    await handleAiCommand(
      fakeDeps(),
      ollamaPromptCommand({ personaId: 9, prompt: 'hi', scopeKey: 'scope-2', source }),
    );

    expect(respondWithMemory).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      'hi',
      source,
      'scope-2',
    );
  });

  it('replies with an error payload when the persona does not exist', async () => {
    vi.spyOn(repo, 'getPersona').mockResolvedValue(undefined);
    const publishCommand = vi.spyOn(redis, 'publishCommand').mockResolvedValue();

    await handleAiCommand(
      fakeDeps(),
      ollamaPromptCommand({ personaId: 999, prompt: 'hi', requestId: 'req-2' }),
    );

    expect(publishCommand).toHaveBeenCalledWith(expect.anything(), {
      target: 'core',
      type: 'ollama.response',
      payload: { requestId: 'req-2', personaId: 999, error: 'persona 999 not found' },
    });
  });

  it('replies with an error payload when the persona is disabled', async () => {
    vi.spyOn(repo, 'getPersona').mockResolvedValue(fakePersona({ id: 10, enabled: false }));
    const publishCommand = vi.spyOn(redis, 'publishCommand').mockResolvedValue();

    await handleAiCommand(fakeDeps(), ollamaPromptCommand({ personaId: 10, prompt: 'hi' }));

    expect(publishCommand).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        payload: expect.objectContaining({ error: 'persona 10 is disabled' }),
      }),
    );
  });

  it('replies with an error payload when the model call itself throws', async () => {
    vi.spyOn(repo, 'getPersona').mockResolvedValue(fakePersona({ id: 11 }));
    vi.spyOn(respond, 'generateOnly').mockRejectedValue(new Error('engine unreachable'));
    const publishCommand = vi.spyOn(redis, 'publishCommand').mockResolvedValue();

    await handleAiCommand(fakeDeps(), ollamaPromptCommand({ personaId: 11, prompt: 'hi' }));

    expect(publishCommand).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        payload: expect.objectContaining({ error: 'engine unreachable' }),
      }),
    );
  });
});
