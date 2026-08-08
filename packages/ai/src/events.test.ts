import type { Redis } from 'ioredis';
import { describe, expect, it, vi } from 'vitest';
import * as commentary from './commentary.js';
import * as cooldown from './cooldown.js';
import { handleStreamEvent } from './events.js';
import * as moderation from './moderation.js';
import * as mood from './mood.js';
import * as repo from './repo.js';
import type { RespondDeps } from './respond.js';
import * as respond from './respond.js';
import { fakeEvent, fakePersona } from './test-helpers.js';
import * as triggers from './triggers.js';

function fakeDeps(): RespondDeps {
  return {
    db: {} as RespondDeps['db'],
    publisher: {} as Redis,
    engine: { checkHealth: vi.fn(), chat: vi.fn() },
  };
}

describe('handleStreamEvent', () => {
  it('activates mood for every enabled persona on any event type', async () => {
    const personaA = fakePersona({ id: 1, moodModifiers: { raid: { durationMs: 1000 } } });
    const personaB = fakePersona({ id: 2, moodModifiers: null });
    vi.spyOn(repo, 'listEnabledPersonas').mockResolvedValue([personaA, personaB]);
    const activateMood = vi.spyOn(mood, 'activateMood');
    vi.spyOn(triggers, 'matchesEventCommentary').mockReturnValue(false);

    await handleStreamEvent(fakeDeps(), fakeEvent({ type: 'raid' }), 'session-1');

    expect(activateMood).toHaveBeenCalledWith(1, 'raid', { raid: { durationMs: 1000 } });
    expect(activateMood).toHaveBeenCalledWith(2, 'raid', null);
  });

  describe('chat.message / chat.command routing', () => {
    it('runs moderation-assist for chat.message when enabled, independent of trigger match', async () => {
      const persona = fakePersona({ id: 1 });
      vi.spyOn(repo, 'listEnabledPersonas').mockResolvedValue([persona]);
      vi.spyOn(mood, 'activateMood').mockImplementation(() => {});
      vi.spyOn(triggers, 'isModerationAssistEnabled').mockReturnValue(true);
      vi.spyOn(triggers, 'matchChatTrigger').mockReturnValue(null);
      const runModerationAssist = vi.spyOn(moderation, 'runModerationAssist').mockResolvedValue();

      const event = fakeEvent({ type: 'chat.message' });
      await handleStreamEvent(fakeDeps(), event, 'session-1');

      expect(runModerationAssist).toHaveBeenCalledWith(expect.anything(), persona, event);
    });

    it('does not run moderation-assist for chat.command events even if enabled', async () => {
      const persona = fakePersona({ id: 1 });
      vi.spyOn(repo, 'listEnabledPersonas').mockResolvedValue([persona]);
      vi.spyOn(mood, 'activateMood').mockImplementation(() => {});
      vi.spyOn(triggers, 'isModerationAssistEnabled').mockReturnValue(true);
      vi.spyOn(triggers, 'matchChatTrigger').mockReturnValue(null);
      const runModerationAssist = vi.spyOn(moderation, 'runModerationAssist').mockResolvedValue();

      await handleStreamEvent(fakeDeps(), fakeEvent({ type: 'chat.command' }), 'session-1');

      expect(runModerationAssist).not.toHaveBeenCalled();
    });

    it('responds and dispatches when a chat trigger matches and is not on cooldown', async () => {
      const persona = fakePersona({ id: 1, cooldownMs: 5000 });
      vi.spyOn(repo, 'listEnabledPersonas').mockResolvedValue([persona]);
      vi.spyOn(mood, 'activateMood').mockImplementation(() => {});
      vi.spyOn(triggers, 'isModerationAssistEnabled').mockReturnValue(false);
      vi.spyOn(triggers, 'matchChatTrigger').mockReturnValue({
        kind: 'mention',
        text: 'hello bot',
      });
      vi.spyOn(cooldown, 'isOnCooldown').mockReturnValue(false);
      const markFired = vi.spyOn(cooldown, 'markFired').mockImplementation(() => {});
      const respondWithMemory = vi.spyOn(respond, 'respondWithMemory').mockResolvedValue('a reply');
      const dispatchReply = vi.spyOn(respond, 'dispatchReply').mockResolvedValue();

      const event = fakeEvent({ type: 'chat.message', platform: 'twitch' });
      await handleStreamEvent(fakeDeps(), event, 'session-42');

      expect(respondWithMemory).toHaveBeenCalledWith(
        expect.anything(),
        persona,
        'hello bot',
        event.source,
        'session-42',
      );
      expect(dispatchReply).toHaveBeenCalledWith(expect.anything(), persona, 'a reply', 'twitch');
      expect(markFired).toHaveBeenCalledWith(1);
    });

    it('skips responding when the persona is on cooldown', async () => {
      const persona = fakePersona({ id: 1, cooldownMs: 5000 });
      vi.spyOn(repo, 'listEnabledPersonas').mockResolvedValue([persona]);
      vi.spyOn(mood, 'activateMood').mockImplementation(() => {});
      vi.spyOn(triggers, 'isModerationAssistEnabled').mockReturnValue(false);
      vi.spyOn(triggers, 'matchChatTrigger').mockReturnValue({ kind: 'mention', text: 'hi' });
      vi.spyOn(cooldown, 'isOnCooldown').mockReturnValue(true);
      const markFired = vi.spyOn(cooldown, 'markFired').mockImplementation(() => {});
      const respondWithMemory = vi.spyOn(respond, 'respondWithMemory');

      await handleStreamEvent(fakeDeps(), fakeEvent({ type: 'chat.message' }), 'session-1');

      expect(respondWithMemory).not.toHaveBeenCalled();
      expect(markFired).not.toHaveBeenCalled();
    });

    it('does nothing further when no chat trigger matches', async () => {
      vi.spyOn(repo, 'listEnabledPersonas').mockResolvedValue([fakePersona({ id: 1 })]);
      vi.spyOn(mood, 'activateMood').mockImplementation(() => {});
      vi.spyOn(triggers, 'isModerationAssistEnabled').mockReturnValue(false);
      vi.spyOn(triggers, 'matchChatTrigger').mockReturnValue(null);
      const respondWithMemory = vi.spyOn(respond, 'respondWithMemory');

      await handleStreamEvent(fakeDeps(), fakeEvent({ type: 'chat.message' }), 'session-1');

      expect(respondWithMemory).not.toHaveBeenCalled();
    });

    it('logs and swallows an error from respondWithMemory/dispatchReply without throwing', async () => {
      vi.spyOn(repo, 'listEnabledPersonas').mockResolvedValue([fakePersona({ id: 1 })]);
      vi.spyOn(mood, 'activateMood').mockImplementation(() => {});
      vi.spyOn(triggers, 'isModerationAssistEnabled').mockReturnValue(false);
      vi.spyOn(triggers, 'matchChatTrigger').mockReturnValue({ kind: 'mention', text: 'hi' });
      vi.spyOn(cooldown, 'isOnCooldown').mockReturnValue(false);
      vi.spyOn(cooldown, 'markFired').mockImplementation(() => {});
      vi.spyOn(respond, 'respondWithMemory').mockRejectedValue(new Error('engine down'));

      await expect(
        handleStreamEvent(fakeDeps(), fakeEvent({ type: 'chat.message' }), 'session-1'),
      ).resolves.toBeUndefined();
    });
  });

  // M11 in the engineering review: both fan-outs used a bare Promise.all over every enabled
  // persona, so an install with many personas enabled fired all of them as concurrent LLM calls
  // at once. Bounded via p-limit (default AI_PERSONA_CONCURRENCY=3) — these prove the bound is
  // actually enforced, not just that every persona still eventually gets handled.
  describe('bounded concurrency (M11)', () => {
    it('never runs more than AI_PERSONA_CONCURRENCY chat-trigger responses concurrently', async () => {
      const PERSONA_COUNT = 6;
      const personas = Array.from({ length: PERSONA_COUNT }, (_, i) => fakePersona({ id: i + 1 }));
      vi.spyOn(repo, 'listEnabledPersonas').mockResolvedValue(personas);
      vi.spyOn(mood, 'activateMood').mockImplementation(() => {});
      vi.spyOn(triggers, 'isModerationAssistEnabled').mockReturnValue(false);
      vi.spyOn(triggers, 'matchChatTrigger').mockReturnValue({ kind: 'mention', text: 'hi' });
      vi.spyOn(cooldown, 'isOnCooldown').mockReturnValue(false);
      vi.spyOn(cooldown, 'markFired').mockImplementation(() => {});
      vi.spyOn(respond, 'dispatchReply').mockResolvedValue();

      let inFlight = 0;
      let peakInFlight = 0;
      const resolvers: Array<() => void> = [];
      vi.spyOn(respond, 'respondWithMemory').mockImplementation(() => {
        inFlight++;
        peakInFlight = Math.max(peakInFlight, inFlight);
        return new Promise((resolve) => {
          resolvers.push(() => {
            inFlight--;
            resolve('reply');
          });
        });
      });

      const done = handleStreamEvent(fakeDeps(), fakeEvent({ type: 'chat.message' }), 'session-1');
      // Let every currently-permitted call actually start before asserting/draining.
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(peakInFlight).toBeLessThanOrEqual(3);
      expect(peakInFlight).toBeGreaterThan(0); // sanity: the mock was actually exercised

      // Drain in waves so more queued calls get a chance to start and re-check the ceiling,
      // rather than asserting on just the first wave.
      while (resolvers.length > 0 || inFlight > 0) {
        const batch = resolvers.splice(0, resolvers.length);
        for (const resolve of batch) resolve();
        await new Promise((resolve) => setTimeout(resolve, 10));
        expect(peakInFlight).toBeLessThanOrEqual(3);
      }
      await done;
    });
  });

  describe('non-chat event commentary', () => {
    it('generates commentary for personas matching event commentary, respecting cooldown', async () => {
      const matching = fakePersona({ id: 1, cooldownMs: 0 });
      const nonMatching = fakePersona({ id: 2 });
      const onCooldown = fakePersona({ id: 3, cooldownMs: 10_000 });
      vi.spyOn(repo, 'listEnabledPersonas').mockResolvedValue([matching, nonMatching, onCooldown]);
      vi.spyOn(mood, 'activateMood').mockImplementation(() => {});
      vi.spyOn(triggers, 'matchesEventCommentary').mockImplementation(
        (persona) => persona.id === 1 || persona.id === 3,
      );
      vi.spyOn(cooldown, 'isOnCooldown').mockImplementation((id) => id === 3);
      const markFired = vi.spyOn(cooldown, 'markFired').mockImplementation(() => {});
      const generateCommentary = vi.spyOn(commentary, 'generateCommentary').mockResolvedValue();

      const event = fakeEvent({ type: 'raid' });
      await handleStreamEvent(fakeDeps(), event, 'session-1');

      expect(generateCommentary).toHaveBeenCalledTimes(1);
      expect(generateCommentary).toHaveBeenCalledWith(expect.anything(), matching, event);
      expect(markFired).toHaveBeenCalledWith(1);
      expect(markFired).not.toHaveBeenCalledWith(3);
    });

    it('does not run commentary or moderation for chat.message/chat.command events', async () => {
      vi.spyOn(repo, 'listEnabledPersonas').mockResolvedValue([fakePersona({ id: 1 })]);
      vi.spyOn(mood, 'activateMood').mockImplementation(() => {});
      vi.spyOn(triggers, 'isModerationAssistEnabled').mockReturnValue(false);
      vi.spyOn(triggers, 'matchChatTrigger').mockReturnValue(null);
      const generateCommentary = vi.spyOn(commentary, 'generateCommentary');

      await handleStreamEvent(fakeDeps(), fakeEvent({ type: 'chat.message' }), 'session-1');

      expect(generateCommentary).not.toHaveBeenCalled();
    });
  });
});
