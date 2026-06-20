/**
 * MIDI integration. node-midi (`midi` package) for native OS MIDI ports —
 * input-only per spec: republishes note-on/off and control-change messages
 * as StreamEvents. No outbound action step; the REST endpoint lets the
 * Dashboard list ports so the streamer can pick one by name (index is not
 * stable across replugs/reboots, so we resolve inputPortName to an index at
 * connect time rather than persisting the index).
 */

import midi from '@julusian/midi';
import { asyncHandler, createLogger } from '@streamtool/shared';
import type { Router } from 'express';
import type { IntegrationDeps, IntegrationModule, RunningIntegration } from '../types.js';

const log = createLogger('integrations');

interface MidiConfig {
  inputPortName?: string;
}

function listPorts(): string[] {
  const probe = new midi.Input();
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
  let input: InstanceType<typeof midi.Input> | null = null;
  let connected = false;

  return {
    name: 'midi',
    async enable() {
      if (!config.inputPortName) return;
      const candidate = new midi.Input();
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
          void deps.publish({
            platform: 'midi',
            type: 'midi.note',
            source,
            data: { channel, note: data1, velocity: data2, on: true },
          });
        } else if (command === 0x80 || (command === 0x90 && data2 === 0)) {
          void deps.publish({
            platform: 'midi',
            type: 'midi.note',
            source,
            data: { channel, note: data1, velocity: data2, on: false },
          });
        } else if (command === 0xb0) {
          void deps.publish({
            platform: 'midi',
            type: 'midi.cc',
            source,
            data: { channel, controller: data1, value: data2 },
          });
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
          res.json({ devices: listPorts() });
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
