/**
 * MIDI integration. node-midi (`@julusian/midi` package) for native OS MIDI ports —
 * input-only per spec: republishes note-on/off and control-change messages
 * as StreamEvents. No outbound action step; the REST endpoint lets the
 * Dashboard list ports so the streamer can pick one by name (index is not
 * stable across replugs/reboots, so we resolve inputPortName to an index at
 * connect time rather than persisting the index).
 *
 * `@julusian/midi` is a native addon loaded lazily (dynamic import, cached after the first
 * successful load), not a top-level `import` — it ships prebuilt bindings for a fixed set of
 * platform/libc combinations, and does NOT publish one for linux-arm64-musl (Alpine on an
 * arm64/Apple Silicon host, e.g. Docker Desktop on an M-series Mac). A top-level import throws
 * at module-load time on that combination, which — since this file is one of a fixed array of
 * modules imported by integrations/index.ts to build the whole service — took down all 10
 * integrations, not just this one. Loading it lazily means that failure only surfaces when
 * someone actually tries to enable MIDI specifically (enable()/registerRoutes' /devices), which
 * matches this codebase's own established principle for a single bad integration (see
 * registry.ts's header comment: a bad config row degrades that one integration to disabled
 * rather than crash-looping the whole service — this is the same principle applied to a
 * load-time native-binding failure instead of a runtime config error).
 */

import { asyncHandler, createLogger } from '@streamtool/shared';
import type { Router } from 'express';
import type { IntegrationDeps, IntegrationModule, RunningIntegration } from '../types.js';

const log = createLogger('integrations');

interface MidiConfig {
  inputPortName?: string;
}

// Minimal shape this file actually uses — kept independent of @julusian/midi's own types so
// nothing here needs a type-only import of a package whose runtime import might not even
// resolve on this platform (type-only imports ARE elided at compile time and wouldn't trigger
// the native binding load, but decoupling avoids any doubt and keeps this file readable without
// jumping to the dependency's own .d.ts).
interface MidiInputHandle {
  getPortCount(): number;
  getPortName(index: number): string;
  openPort(index: number): void;
  closePort(): void;
  on(event: 'message', listener: (deltaTime: number, message: number[]) => void): void;
}

let midiModulePromise: Promise<{ Input: new () => MidiInputHandle }> | null = null;

/** Loads @julusian/midi on first use, caches the result (success or failure) so a platform
 * without the native binding fails the same clear way every time rather than retrying and
 * re-throwing a slightly different stack each call. */
function loadMidi(): Promise<{ Input: new () => MidiInputHandle }> {
  midiModulePromise ??= import('@julusian/midi').then(
    (mod) => mod.default as unknown as { Input: new () => MidiInputHandle },
    (err) => {
      log.error(
        'midi: native binding unavailable on this platform — MIDI integration disabled, every other integration is unaffected',
        { error: err },
      );
      throw err;
    },
  );
  return midiModulePromise;
}

async function listPorts(): Promise<string[]> {
  const { Input } = await loadMidi();
  const probe = new Input();
  try {
    const names: string[] = [];
    for (let i = 0; i < probe.getPortCount(); i++) names.push(probe.getPortName(i));
    return names;
  } finally {
    // Unauthenticated GET /devices creates a fresh native handle every call
    // — never closing it leaks one per request.
    probe.closePort();
  }
}

function create(deps: IntegrationDeps): RunningIntegration {
  const config = deps.config as MidiConfig;
  let input: MidiInputHandle | null = null;
  let connected = false;

  return {
    name: 'midi',
    async enable() {
      if (!config.inputPortName) return;
      let Input: new () => MidiInputHandle;
      try {
        ({ Input } = await loadMidi());
      } catch {
        return; // already logged in loadMidi(); this integration just stays disabled
      }
      const candidate = new Input();
      const portIndex = Array.from({ length: candidate.getPortCount() }, (_, i) => i).find(
        (i) => candidate.getPortName(i) === config.inputPortName,
      );
      if (portIndex === undefined) {
        log.error(`midi: no port named "${config.inputPortName}" found`, {
          portName: config.inputPortName,
        });
        candidate.closePort();
        return;
      }
      candidate.on('message', (_deltaTime, message) => {
        const [status, data1, data2] = message;
        const command = status & 0xf0;
        const channel = status & 0x0f;
        const source = { userId: 'midi', username: 'midi', displayName: 'MIDI' };
        if (command === 0x90 && data2 > 0) {
          deps
            .publish({
              platform: 'midi',
              type: 'midi.note',
              source,
              data: { channel, note: data1, velocity: data2, on: true },
            })
            .catch((err) => log.error('failed to publish midi.note event', { error: err }));
        } else if (command === 0x80 || (command === 0x90 && data2 === 0)) {
          deps
            .publish({
              platform: 'midi',
              type: 'midi.note',
              source,
              data: { channel, note: data1, velocity: data2, on: false },
            })
            .catch((err) => log.error('failed to publish midi.note event', { error: err }));
        } else if (command === 0xb0) {
          deps
            .publish({
              platform: 'midi',
              type: 'midi.cc',
              source,
              data: { channel, controller: data1, value: data2 },
            })
            .catch((err) => log.error('failed to publish midi.cc event', { error: err }));
        }
      });
      candidate.openPort(portIndex);
      input = candidate;
      connected = true;
    },
    async disable() {
      input?.closePort();
      input = null;
      connected = false;
    },
    isConnected() {
      return connected;
    },
    registerRoutes(router: Router) {
      router.get(
        '/devices',
        asyncHandler(async (_req, res) => {
          try {
            res.json({ devices: await listPorts() });
          } catch {
            res
              .status(503)
              .json({ error: 'MIDI native binding is unavailable on this platform/host.' });
          }
        }),
      );
    },
  };
}

export const midiModule: IntegrationModule = {
  name: 'midi',
  configSchema: {
    type: 'object',
    properties: { inputPortName: { type: 'string' } },
  },
  create,
};
