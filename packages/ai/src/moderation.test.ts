import type { Redis } from 'ioredis';
import { describe, expect, it, vi } from 'vitest';
import { runModerationAssist } from './moderation.js';
import * as redis from './redis.js';
import type { RespondDeps } from './respond.js';
import * as respond from './respond.js';
import { fakeEvent, fakePersona } from './test-helpers.js';

function fakeDeps(): RespondDeps {
  return {
    db: {} as RespondDeps['db'],
    publisher: {} as Redis,
    engine: { checkHealth: vi.fn(), chat: vi.fn() },
  };
}

describe('runModerationAssist', () => {
  it('no-ops for an empty/whitespace-only message without calling the model', async () => {
    const generateOnly = vi.spyOn(respond, 'generateOnly');
    const publishEvent = vi.spyOn(redis, 'publishEvent').mockResolvedValue();
    const deps = fakeDeps();
    const persona = fakePersona();

    await runModerationAssist(deps, persona, fakeEvent({ data: { text: '   ' } }));

    expect(generateOnly).not.toHaveBeenCalled();
    expect(publishEvent).not.toHaveBeenCalled();
  });

  it('publishes moderation.flag when the model returns a flagged verdict', async () => {
    vi.spyOn(respond, 'generateOnly').mockResolvedValue(
      JSON.stringify({
        flagged: true,
        reason: 'spam',
        suggestedAction: 'timeout',
        durationSec: 60,
      }),
    );
    const publishEvent = vi.spyOn(redis, 'publishEvent').mockResolvedValue();
    const deps = fakeDeps();
    const persona = fakePersona({ id: 5, name: 'ModBot' });
    const event = fakeEvent({
      platform: 'twitch',
      data: { text: 'buy followers at spam.example', messageId: 'm1' },
    });

    await runModerationAssist(deps, persona, event);

    expect(publishEvent).toHaveBeenCalledTimes(1);
    const [, published] = publishEvent.mock.calls[0];
    expect(published).toMatchObject({
      platform: 'twitch',
      type: 'moderation.flag',
      data: {
        message: 'buy followers at spam.example',
        messageId: 'm1',
        reason: 'spam',
        suggestedAction: 'timeout',
        durationSec: 60,
        personaId: 5,
        personaName: 'ModBot',
      },
    });
  });

  it('does not publish when the model returns a non-flagged verdict', async () => {
    vi.spyOn(respond, 'generateOnly').mockResolvedValue(
      JSON.stringify({ flagged: false, reason: 'fine', suggestedAction: 'none' }),
    );
    const publishEvent = vi.spyOn(redis, 'publishEvent').mockResolvedValue();
    await runModerationAssist(fakeDeps(), fakePersona(), fakeEvent({ data: { text: 'hello!' } }));
    expect(publishEvent).not.toHaveBeenCalled();
  });

  it('does not publish when the model response is not parseable JSON', async () => {
    vi.spyOn(respond, 'generateOnly').mockResolvedValue('not json at all');
    const publishEvent = vi.spyOn(redis, 'publishEvent').mockResolvedValue();
    await runModerationAssist(fakeDeps(), fakePersona(), fakeEvent({ data: { text: 'hi' } }));
    expect(publishEvent).not.toHaveBeenCalled();
  });

  it('does not publish and does not throw when the model response is missing the flagged field', async () => {
    vi.spyOn(respond, 'generateOnly').mockResolvedValue(
      JSON.stringify({ reason: 'no flagged key' }),
    );
    const publishEvent = vi.spyOn(redis, 'publishEvent').mockResolvedValue();
    await runModerationAssist(fakeDeps(), fakePersona(), fakeEvent({ data: { text: 'hi' } }));
    expect(publishEvent).not.toHaveBeenCalled();
  });

  it('handles a model call throwing without propagating the error', async () => {
    vi.spyOn(respond, 'generateOnly').mockRejectedValue(new Error('model down'));
    const publishEvent = vi.spyOn(redis, 'publishEvent').mockResolvedValue();
    await expect(
      runModerationAssist(fakeDeps(), fakePersona(), fakeEvent({ data: { text: 'hi' } })),
    ).resolves.toBeUndefined();
    expect(publishEvent).not.toHaveBeenCalled();
  });

  it('extracts a JSON object even when the model wraps it in a code fence / extra text', async () => {
    vi.spyOn(respond, 'generateOnly').mockResolvedValue(
      '```json\n{"flagged": true, "reason": "wrapped", "suggestedAction": "delete"}\n```',
    );
    const publishEvent = vi.spyOn(redis, 'publishEvent').mockResolvedValue();
    await runModerationAssist(fakeDeps(), fakePersona(), fakeEvent({ data: { text: 'hi' } }));
    expect(publishEvent).toHaveBeenCalledTimes(1);
  });
});
