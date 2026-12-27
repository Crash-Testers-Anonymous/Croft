/** Against a fake Home Assistant only. */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  captureLight,
  haClient,
  LightController,
  MAX_HOLD_MS,
  type Snapshot,
  type SnapshotStore,
} from './homeassistant-lights.js';

let server: Server;
let url: string;
let calls: { service: string; body: Record<string, unknown> }[] = [];
let states: Record<string, { state: string; attributes: Record<string, unknown> }> = {};
let token: string | undefined;

beforeEach(async () => {
  calls = [];
  states = {
    'light.desk': {
      state: 'on',
      attributes: {
        brightness: 120,
        color_mode: 'color_temp',
        color_temp_kelvin: 2700,
        hs_color: [30, 60],
        supported_color_modes: ['color_temp', 'hs'],
      },
    },
    'light.shelf': { state: 'off', attributes: { supported_color_modes: ['brightness'] } },
    'light.bed': { state: 'on', attributes: {} },
  };
  server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => {
      body += c;
    });
    req.on('end', () => {
      token = req.headers.authorization;
      const id = req.url?.match(/^\/api\/states\/(.+)$/)?.[1];
      if (id) {
        res.statusCode = states[id] ? 200 : 404;
        res.end(JSON.stringify(states[id] ?? {}));
        return;
      }
      const service = req.url?.split('/').pop() ?? '';
      calls.push({ service, body: JSON.parse(body) });
      res.end('[]');
    });
  });
  await new Promise<void>((r) => server.listen(0, r));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(async () => {
  vi.useRealTimers();
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
});

function memoryStore(): SnapshotStore & { value: Snapshot | null } {
  const store = {
    value: null as Snapshot | null,
    load: async () => structuredClone(store.value),
    save: async (s: Snapshot) => {
      store.value = structuredClone(s);
    },
    clear: async () => {
      store.value = null;
    },
  };
  return store;
}

const controller = (store: SnapshotStore, chosen = ['light.desk', 'light.shelf']) =>
  new LightController(
    () => haClient(url, 'secret'),
    store,
    () => chosen,
    vi.fn(),
  );

const red = { colour: '#ff0000', brightness: 80, mode: 'solid' as const, seconds: 30 };

describe('LightController', () => {
  it('sets only the chosen lights, then restores exactly what was there', async () => {
    const store = memoryStore();
    const lights = controller(store);
    await lights.effect(red);
    expect(calls.map((c) => c.body.entity_id).sort()).toEqual(['light.desk', 'light.shelf']);
    expect(calls.find((c) => c.body.entity_id === 'light.shelf')?.body).toEqual({
      entity_id: 'light.shelf',
      brightness_pct: 80,
    });
    expect(token).toBe('Bearer secret');

    calls = [];
    await lights.restore();
    expect(calls).toEqual(
      expect.arrayContaining([
        {
          service: 'turn_on',
          body: { entity_id: 'light.desk', brightness: 120, color_temp_kelvin: 2700 },
        },
        { service: 'turn_off', body: { entity_id: 'light.shelf' } },
      ]),
    );
    expect(store.value).toBeNull();
  });

  it('keeps the first memory when effects overlap, and caps the total time', async () => {
    const store = memoryStore();
    const lights = controller(store);
    await lights.effect(red);
    const first = store.value as Snapshot;
    states['light.desk'] = { state: 'on', attributes: { brightness: 200, color_mode: 'rgb' } };
    await lights.effect({ ...red, seconds: 120 });
    expect(store.value?.lights).toEqual(first.lights);
    expect(store.value?.restoreAt).toBeGreaterThan(first.restoreAt);
    store.value = {
      ...first,
      takenAt: Date.now() - MAX_HOLD_MS + 1000,
      restoreAt: Date.now() + 500,
    };
    await lights.effect({ ...red, seconds: 120 });
    expect(store.value.restoreAt).toBe(store.value.takenAt + MAX_HOLD_MS);
    await lights.restore();
  });

  it('restores after a restart, and holds on to a light that is unavailable', async () => {
    const store = memoryStore();
    store.value = {
      lights: [captureLight('light.desk', states['light.desk'] as never)],
      takenAt: Date.now() - 1000,
      restoreAt: Date.now() - 1,
    };
    states['light.desk'] = { state: 'unavailable', attributes: {} };
    await controller(store).recover();
    expect(calls).toHaveLength(0);
    expect(store.value?.lights).toHaveLength(1);
    states['light.desk'] = { state: 'on', attributes: {} };
    await controller(store).recover();
    expect(calls).toHaveLength(1);
    expect(store.value).toBeNull();
  });

  it('refuses when nothing is chosen or reachable', async () => {
    await expect(controller(memoryStore(), []).effect(red)).rejects.toThrow('No lights');
    await expect(controller(memoryStore(), ['light.gone']).effect(red)).rejects.toThrow(
      'available',
    );
    expect(calls).toHaveLength(0);
  });
});
