import type { Database } from '@streamtool/db';
import type { StreamEvent } from '@streamtool/shared';
import { beforeEach, describe, expect, it } from 'vitest';
import { filterEvent, filterFxData, recordBlock, setFilterState } from './viewer-filter.js';

const word = {
  ruleType: 'word',
  pattern: 'badword',
  threshold: null,
  minLength: null,
  exemptAtLevel: 'moderator' as const,
};
const db = { transaction: async () => {} } as unknown as Database;

const event = (type: string, data: object, displayName = 'Vee') =>
  ({
    id: '1',
    type,
    platform: 'twitch',
    timestamp: '',
    source: { userId: 'u1', username: 'vee', displayName },
    data,
  }) as StreamEvent;

describe('filterEvent', () => {
  beforeEach(() => setFilterState({ rules: [word], blocked: [] }));

  it('keeps an alert but drops a message automod would catch', () => {
    const out = filterEvent(event('cheer', { bits: 5, message: 'a BADWORD here' }));
    expect(out?.data).toEqual({ bits: 5, message: '' });
  });

  it('drops the whole chat message', () => {
    expect(filterEvent(event('chat.message', { text: 'badword' }))).toBeNull();
  });

  it('replaces a name with a banned word and cuts long text', () => {
    expect(filterEvent(event('follow', {}, 'xXbadwordXx'))?.source.displayName).toBe('Someone');
    const long = filterEvent(event('donation', { message: 'y'.repeat(900) }));
    expect((long as StreamEvent).data.message).toHaveLength(300);
  });

  it('respects the exemption level', () => {
    const data = { text: 'badword', userLevel: 'moderator' };
    expect(filterEvent(event('chat.message', data))).not.toBeNull();
  });

  it('drops a blocked user until unblocked', async () => {
    await recordBlock(db, 'u1', true);
    expect(filterEvent(event('follow', {}))).toBeNull();
    await recordBlock(db, 'u1', false);
    expect(filterEvent(event('follow', {}))).not.toBeNull();
  });
});

describe('filterFxData', () => {
  beforeEach(() => setFilterState({ rules: [word], blocked: ['bad'] }));

  it('shows nothing for a blocked user or a message automod would catch', () => {
    expect(filterFxData({ effect: 'kappagen', userId: 'bad' })).toBeNull();
    expect(filterFxData({ effect: 'kappagen', text: '!kappagen badword' })).toBeNull();
    expect(filterFxData({ effect: 'confetti', userId: 'ok' })).not.toBeNull();
  });
});
