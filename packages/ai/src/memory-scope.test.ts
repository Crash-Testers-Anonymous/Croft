import type { StreamEventSource } from '@streamtool/shared';
import { describe, expect, it } from 'vitest';
import { resolveScopeKey } from './memory-scope.js';

const source: StreamEventSource = {
  userId: 'user-42',
  username: 'someviewer',
  displayName: 'SomeViewer',
};

describe('resolveScopeKey', () => {
  it("returns the fixed string 'global' for global scope, regardless of source/session", () => {
    expect(resolveScopeKey('global', source, 'session-1')).toBe('global');
  });

  it('returns the source userId for per-user scope', () => {
    expect(resolveScopeKey('per-user', source, 'session-1')).toBe('user-42');
  });

  it('returns the sessionId for session scope', () => {
    expect(resolveScopeKey('session', source, 'session-1')).toBe('session-1');
  });

  it('falls back to sessionId for any unrecognized scope value (default case)', () => {
    expect(resolveScopeKey('bogus' as never, source, 'session-1')).toBe('session-1');
  });
});
