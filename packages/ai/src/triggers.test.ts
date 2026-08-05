import { describe, expect, it } from 'vitest';
import { fakeEvent, fakePersona } from './test-helpers.js';
import { isModerationAssistEnabled, matchChatTrigger, matchesEventCommentary } from './triggers.js';

describe('matchChatTrigger', () => {
  it('returns null when the persona is disabled', () => {
    const persona = fakePersona({ enabled: false, triggerConfig: { fullChatMode: true } });
    expect(matchChatTrigger(persona, fakeEvent())).toBeNull();
  });

  it('returns null when the event platform is not in the persona platform allow-list', () => {
    const persona = fakePersona({
      triggerConfig: { fullChatMode: true, platforms: ['youtube'] },
    });
    expect(matchChatTrigger(persona, fakeEvent({ platform: 'twitch' }))).toBeNull();
  });

  it('allows every platform when the allow-list is empty or omitted', () => {
    const persona = fakePersona({ triggerConfig: { fullChatMode: true, platforms: [] } });
    expect(matchChatTrigger(persona, fakeEvent({ platform: 'twitch' }))).not.toBeNull();
  });

  describe('chat.command events', () => {
    const persona = fakePersona({ triggerConfig: { commands: ['ask', 'gpt'] } });

    it('matches a configured command case-insensitively and joins args as text', () => {
      const event = fakeEvent({
        type: 'chat.command',
        data: { command: 'ASK', args: ['what', 'is', 'the', 'weather'] },
      });
      expect(matchChatTrigger(persona, event)).toEqual({
        kind: 'command',
        text: 'what is the weather',
      });
    });

    it('returns text "" when args is missing/not an array', () => {
      const event = fakeEvent({ type: 'chat.command', data: { command: 'gpt' } });
      expect(matchChatTrigger(persona, event)).toEqual({ kind: 'command', text: '' });
    });

    it('returns null for a command not in the config list', () => {
      const event = fakeEvent({ type: 'chat.command', data: { command: 'unknown' } });
      expect(matchChatTrigger(persona, event)).toBeNull();
    });

    it('returns null when triggerConfig has no commands list at all', () => {
      const noCommands = fakePersona({ triggerConfig: { fullChatMode: false } });
      const event = fakeEvent({ type: 'chat.command', data: { command: 'ask' } });
      expect(matchChatTrigger(noCommands, event)).toBeNull();
    });
  });

  describe('chat.message events', () => {
    it('matches on the persona name mention (case-insensitive substring)', () => {
      const persona = fakePersona({ name: 'StreamBot', triggerConfig: { chatMention: true } });
      const event = fakeEvent({ data: { text: 'hey streambot, how are you?' } });
      expect(matchChatTrigger(persona, event)).toEqual({
        kind: 'mention',
        text: 'hey streambot, how are you?',
      });
    });

    it('matches on an extra configured trigger word', () => {
      const persona = fakePersona({
        name: 'StreamBot',
        triggerConfig: { chatMention: true, triggerWords: ['assistant'] },
      });
      const event = fakeEvent({ data: { text: 'hey assistant, help me' } });
      expect(matchChatTrigger(persona, event)?.kind).toBe('mention');
    });

    it('returns null when chatMention is on but neither name nor trigger words appear', () => {
      const persona = fakePersona({ name: 'StreamBot', triggerConfig: { chatMention: true } });
      const event = fakeEvent({ data: { text: 'just chatting about games' } });
      expect(matchChatTrigger(persona, event)).toBeNull();
    });

    it('falls back to full-chat mode when chatMention does not match but fullChatMode is on', () => {
      const persona = fakePersona({
        name: 'StreamBot',
        triggerConfig: { chatMention: true, fullChatMode: true },
      });
      const event = fakeEvent({ data: { text: 'anything at all' } });
      expect(matchChatTrigger(persona, event)).toEqual({
        kind: 'full-chat',
        text: 'anything at all',
      });
    });

    it('returns null when neither chatMention nor fullChatMode is configured', () => {
      const persona = fakePersona({ triggerConfig: {} });
      expect(matchChatTrigger(persona, fakeEvent({ data: { text: 'hello' } }))).toBeNull();
    });
  });

  it('returns null for event types other than chat.message/chat.command', () => {
    const persona = fakePersona({ triggerConfig: { fullChatMode: true } });
    expect(matchChatTrigger(persona, fakeEvent({ type: 'follow' }))).toBeNull();
  });
});

describe('matchesEventCommentary', () => {
  it('returns false when disabled', () => {
    const persona = fakePersona({ enabled: false, triggerConfig: { eventCommentary: 'all' } });
    expect(matchesEventCommentary(persona, fakeEvent({ type: 'raid' }))).toBe(false);
  });

  it("returns true for any event type when eventCommentary is 'all'", () => {
    const persona = fakePersona({ triggerConfig: { eventCommentary: 'all' } });
    expect(matchesEventCommentary(persona, fakeEvent({ type: 'raid' }))).toBe(true);
    expect(matchesEventCommentary(persona, fakeEvent({ type: 'subscribe' }))).toBe(true);
  });

  it('returns true only for event types in an explicit list', () => {
    const persona = fakePersona({ triggerConfig: { eventCommentary: ['raid', 'follow'] } });
    expect(matchesEventCommentary(persona, fakeEvent({ type: 'raid' }))).toBe(true);
    expect(matchesEventCommentary(persona, fakeEvent({ type: 'subscribe' }))).toBe(false);
  });

  it('returns false when eventCommentary is not configured', () => {
    const persona = fakePersona({ triggerConfig: {} });
    expect(matchesEventCommentary(persona, fakeEvent({ type: 'raid' }))).toBe(false);
  });

  it('respects the platform allow-list the same way chat triggers do', () => {
    const persona = fakePersona({
      triggerConfig: { eventCommentary: 'all', platforms: ['youtube'] },
    });
    expect(matchesEventCommentary(persona, fakeEvent({ type: 'raid', platform: 'twitch' }))).toBe(
      false,
    );
  });
});

describe('isModerationAssistEnabled', () => {
  it('returns true only when enabled and moderationAssist is truthy', () => {
    expect(
      isModerationAssistEnabled(fakePersona({ triggerConfig: { moderationAssist: true } })),
    ).toBe(true);
  });

  it('returns false when disabled even if moderationAssist is set', () => {
    expect(
      isModerationAssistEnabled(
        fakePersona({ enabled: false, triggerConfig: { moderationAssist: true } }),
      ),
    ).toBe(false);
  });

  it('returns false when moderationAssist is not configured', () => {
    expect(isModerationAssistEnabled(fakePersona({ triggerConfig: {} }))).toBe(false);
  });
});
