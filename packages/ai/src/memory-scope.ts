import type { StreamEventSource } from '@streamtool/shared';
import type { MemoryScope } from './types.js';

/**
 * Resolves the `persona_memory.scope_key` to read/write for a given persona
 * memoryScope and the message that triggered it. 'session' uses a
 * process-lifetime id (reset each stream, since restarting the service is a
 * reasonable proxy for "new stream" until Phase 1's stream_sessions table is
 * wired up here) rather than a fixed string, so memory doesn't silently
 * carry over across streams.
 */
export function resolveScopeKey(
  memoryScope: MemoryScope,
  source: StreamEventSource,
  sessionId: string,
): string {
  switch (memoryScope) {
    case 'global':
      return 'global';
    case 'per-user':
      return source.userId;
    default:
      return sessionId;
  }
}
