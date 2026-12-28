/** Against a fake Home Assistant only. */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  captureLight,
  haClient,
  LightController,
  MAX_HOLD_MS,
  SETTLE_LIMIT_MS,
  SETTLE_POLL_MS,
  type Snapshot,
  type SnapshotStore,
} from './homeassistant-lights.js';

let server: Server;
let url: string;
let calls: { service: string; body: Record<string, unknown> }[] = [];
let states: Record<string, { state: string; attributes: Record<string, unknown> }> = {};
let token: string | undefined;
/** When set, Home Assistant accepts commands but does not report the new state yet. */
let lagging = false;

function obey(service: string, body: Record<string, unknown>): void {
  const light = states[String(body.entity_id)];
  if (!light || lagging) return;
  light.state = service === 'turn_on' ? 'on' : 'off';
  if (service !== 'turn_on') return;
  const { entity_id: _, brightness_pct, ...data } = body;
  Object.assign(light.attributes, data);
  if (brightness_pct) light.attributes.brightness = Math.round(Number(brightness_pct) * 2.55);
  if (data.rgb_color) light.attributes.color_mode = 'rgb';
  if (data.color_temp_kelvin) light.attributes.color_mode = 'color_temp';
}

beforeEach(async () => {
  calls = [];
  lagging = false;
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
      obey(service, JSON.parse(body));
      res.end('[]');
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
  });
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

/** Lets time pass, and what that starts finish. The answers of the fake Home Assistant come over a
 * real connection, so they take real time; the controller's clock stands still meanwhile. */
async function pass(ms: number, lights: LightController): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms);
  await (lights as unknown as { queue: Promise<unknown> }).queue;
}

/** The delayed check that Home Assistant has taken the restore. */
async function settled(store: { value: Snapshot | null }, lights: LightController): Promise<void> {
  await pass(SETTLE_POLL_MS, lights);
  expect(store.value).toBeNull();
}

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
    await settled(store, lights);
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
    const lights = controller(store);
    await lights.recover();
    expect(calls).toHaveLength(0);
    await pass(SETTLE_POLL_MS, lights);
    expect(store.value?.lights).toHaveLength(1);
    states['light.desk'] = { state: 'on', attributes: {} };
    await controller(store).recover();
    expect(calls).toHaveLength(1);
    lights.stop();
  });

  it('never takes an effect for the own look while a restore is still settling', async () => {
    const store = memoryStore();
    const lights = controller(store, ['light.desk']);
    await lights.effect(red);
    const own = store.value?.lights;
    lagging = true; // the lamp still reports the effect after being told to go back
    await lights.restore();
    expect(store.value?.lights).toEqual(own);
    await lights.effect(red);
    expect(store.value?.lights).toEqual(own);
    lagging = false;
    await lights.restore();
    await settled(store, lights);
    expect(states['light.desk'].attributes.color_temp_kelvin).toBe(2700);
    expect(SETTLE_LIMIT_MS).toBeGreaterThan(SETTLE_POLL_MS);
  });

  it('goes back to the longer effect after a short one, and restores after the last', async () => {
    const store = memoryStore();
    const lights = controller(store, ['light.desk']);
    const sent = () => calls.map((c) => c.body.rgb_color ?? c.body.color_temp_kelvin);
    await lights.effect({ ...red, seconds: 3 });
    await lights.effect({ ...red, colour: '#0000ff', seconds: 1 });
    await pass(999, lights);
    expect(sent()).toHaveLength(2);
    await pass(1, lights);
    expect(sent()).toEqual([
      [255, 0, 0],
      [0, 0, 255],
      [255, 0, 0],
    ]);
    await pass(1999, lights);
    expect(sent()).toHaveLength(3);
    await pass(1, lights);
    expect(sent().at(-1)).toBe(2700);
    await settled(store, lights);
  });

  it('refuses when nothing is chosen or reachable', async () => {
    await expect(controller(memoryStore(), []).effect(red)).rejects.toThrow('No lights');
    await expect(controller(memoryStore(), ['light.gone']).effect(red)).rejects.toThrow(
      'available',
    );
    expect(calls).toHaveLength(0);
  });
});
