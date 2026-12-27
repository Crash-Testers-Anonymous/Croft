import type { StreamEvent } from '@streamtool/shared';
import { beforeEach, describe, expect, it } from 'vitest';
import { isShownOnScreens, setScreenRules } from './screen-filter.js';

const chat = (text: string, data: object = {}, name = 'Viewer'): StreamEvent => ({
  id: '1',
  timestamp: new Date().toISOString(),
  platform: 'twitch',
  type: 'chat.message',
  source: { userId: '1', username: name.toLowerCase(), displayName: name },
  data: { text, ...data },
});

const word = {
  ruleType: 'word',
  pattern: 'BadWord',
  threshold: null,
  minLength: null,
  exemptAtLevel: 'moderator' as const,
};

describe('isShownOnScreens', () => {
  beforeEach(() => setScreenRules([word]));

  it('shows no chat before the rules are read', () => {
    setScreenRules(null);
    expect(isShownOnScreens(chat('hello'))).toBe(false);
  });

  it('hides messages automod would act on, except from exempt users', () => {
    expect(isShownOnScreens(chat('hello'))).toBe(true);
    expect(isShownOnScreens(chat('a badword here'))).toBe(false);
    expect(isShownOnScreens(chat('a badword here', { userLevel: 'moderator' }))).toBe(true);
  });

  it('hides a message from a blocked name', () => {
    expect(isShownOnScreens(chat('hello', {}, 'xBadWordx'))).toBe(false);
  });

  it('passes other events', () => {
    setScreenRules(null);
    expect(isShownOnScreens({ ...chat('x'), type: 'message.delete' })).toBe(true);
  });
});
