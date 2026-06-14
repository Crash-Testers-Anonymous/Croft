import { afterEach, describe, expect, it, vi } from 'vitest';
import { createLogger } from './logger.js';

// vi.spyOn(process.stdout/stderr, 'write') has an overloaded signature that's awkward to name
// precisely here — this helper only reads mock.calls, so we narrow to just that shape.
interface WriteSpy {
  mock: { calls: unknown[][] };
}

function parseLine(spy: WriteSpy, callIndex = 0): Record<string, unknown> {
  const call = spy.mock.calls[callIndex];
  return JSON.parse(String(call[0]).trimEnd());
}

describe('createLogger', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('writes info/debug to stdout as one JSON line with service/level/message/timestamp', () => {
    const stdoutSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const logger = createLogger('core');

    logger.info('listening on :4000');

    const record = parseLine(stdoutSpy);
    expect(record.service).toBe('core');
    expect(record.level).toBe('info');
    expect(record.message).toBe('listening on :4000');
    expect(typeof record.timestamp).toBe('string');
  });

  it('writes warn/error to stderr, not stdout', () => {
    const stdoutSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const stderrSpy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const logger = createLogger('core');

    logger.warn('event handling backlog');
    logger.error('fatal error during startup');

    expect(stdoutSpy).not.toHaveBeenCalled();
    expect(stderrSpy).toHaveBeenCalledTimes(2);
    expect(parseLine(stderrSpy, 0).level).toBe('warn');
    expect(parseLine(stderrSpy, 1).level).toBe('error');
  });

  it('passes through the review-called-out optional fields (eventId, requestId, actionId)', () => {
    const stdoutSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const logger = createLogger('core');

    logger.info('action ran', { eventId: 'evt-1', requestId: 'req-1', actionId: 42 });

    const record = parseLine(stdoutSpy);
    expect(record.eventId).toBe('evt-1');
    expect(record.requestId).toBe('req-1');
    expect(record.actionId).toBe(42);
  });

  it('serializes Error objects (message/stack/name), not `{}`', () => {
    const stderrSpy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const logger = createLogger('core');

    logger.error('db write failed', { error: new Error('db unavailable') });

    const record = parseLine(stderrSpy);
    expect(record.error).toMatchObject({ name: 'Error', message: 'db unavailable' });
    expect(typeof (record.error as { stack: unknown }).stack).toBe('string');
  });

  it('redacts known-sensitive field names at the top level', () => {
    const stdoutSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const logger = createLogger('twitch');

    logger.info('token refreshed', {
      accessToken: 'super-secret-value',
      refreshToken: 'also-secret',
      userId: 'u1',
    });

    const record = parseLine(stdoutSpy);
    expect(record.accessToken).toBe('[REDACTED]');
    expect(record.refreshToken).toBe('[REDACTED]');
    expect(record.userId).toBe('u1');
  });

  it('redacts sensitive field names nested inside metadata objects', () => {
    const stdoutSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const logger = createLogger('twitch');

    logger.info('config loaded', {
      account: { username: 'streamer1', oauthClientSecret: 'shh', accessToken: 'shh2' },
    });

    const record = parseLine(stdoutSpy);
    const account = record.account as Record<string, unknown>;
    expect(account.username).toBe('streamer1');
    expect(account.oauthClientSecret).toBe('[REDACTED]');
    expect(account.accessToken).toBe('[REDACTED]');
  });

  it('redacts sensitive keys regardless of casing/punctuation (access_token, ACCESS-TOKEN)', () => {
    const stdoutSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const logger = createLogger('twitch');

    logger.info('leak check', { access_token: 'a', 'ACCESS-TOKEN': 'b' });

    const record = parseLine(stdoutSpy);
    expect(record.access_token).toBe('[REDACTED]');
    expect(record['ACCESS-TOKEN']).toBe('[REDACTED]');
  });

  it('child() merges base fields into every subsequent call without repeating them', () => {
    const stdoutSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const logger = createLogger('core').child({ requestId: 'req-42' });

    logger.info('handling request');
    logger.info('request finished', { actionId: 7 });

    expect(parseLine(stdoutSpy, 0).requestId).toBe('req-42');
    const second = parseLine(stdoutSpy, 1);
    expect(second.requestId).toBe('req-42');
    expect(second.actionId).toBe(7);
  });
});
