/** The two screen toys that need OBS itself, against a fake OBS. */
import { describe, expect, it, vi } from 'vitest';
import {
  barrelRoll,
  barrelRollEverywhere,
  cameraFrames,
  centreOf,
  type RestoreStore,
  restoreSources,
} from './obs-toys.js';

const transform = {
  alignment: 5, // top left
  positionX: 100,
  positionY: 50,
  rotation: 0,
  width: 400,
  height: 200,
  boundsType: 'OBS_BOUNDS_NONE',
};

function fakeObs(overrides: Record<string, unknown> = {}) {
  // biome-ignore lint/suspicious/noExplicitAny: request payloads are read loosely
  const calls: { request: string; data: any }[] = [];
  const obs = {
    calls,
    call: vi.fn(async (request: string, data: unknown) => {
      calls.push({ request, data });
      if (request === 'GetSceneItemId') return { sceneItemId: 7 };
      if (request === 'GetSceneItemTransform') {
        return { sceneItemTransform: { ...transform, ...overrides } };
      }
      if (request === 'GetSourceScreenshot') return { imageData: 'data:image/jpg;base64,AAAA' };
      return {};
    }),
  };
  return obs;
}

const sleep = async () => {};

const home = { alignment: 5, positionX: 100, positionY: 50, rotation: 0 };
const target = { sceneName: 'Live', sourceName: 'Cam' };

function fakeStore() {
  const rows = new Map<string, Parameters<RestoreStore['save']>[0]>();
  const key = (t: typeof target) => `${t.sceneName}/${t.sourceName}`;
  const store: RestoreStore = {
    load: async (t) => rows.get(key(t))?.transform ?? null,
    save: async (row) => void rows.set(key(row), row),
    clear: async (t) => void rows.delete(key(t)),
    list: async () => [...rows.values()],
  };
  return { rows, store };
}

/** An OBS that goes away after `after` moves of the source. */
function disconnecting(after: number) {
  const obs = fakeObs();
  const real = obs.call.getMockImplementation();
  let moves = 0;
  let gone = false;
  obs.call.mockImplementation(async (request: string, data: unknown) => {
    if (request === 'SetSceneItemTransform' && ++moves > after) gone = true;
    if (gone) throw new Error('Not connected');
    return real?.(request, data) as never;
  });
  return obs;
}

describe('centreOf', () => {
  it('finds the middle from the anchor OBS positions by', () => {
    expect(centreOf(transform)).toEqual({ x: 300, y: 150 });
    expect(centreOf({ ...transform, alignment: 0 })).toEqual({ x: 100, y: 50 });
    expect(centreOf({ ...transform, alignment: 10 })).toEqual({ x: -100, y: -50 }); // bottom right
    const turned = centreOf({ ...transform, rotation: 90 });
    expect(turned.x).toBeCloseTo(0);
    expect(turned.y).toBeCloseTo(250);
  });

  it('uses the bounding box when the source has one', () => {
    const boxed = {
      ...transform,
      boundsType: 'OBS_BOUNDS_SCALE_INNER',
      boundsWidth: 200,
      boundsHeight: 100,
    };
    expect(centreOf(boxed)).toEqual({ x: 200, y: 100 });
  });
});

describe('barrelRoll', () => {
  it('turns the source once about its middle and puts it back', async () => {
    const obs = fakeObs();
    await barrelRoll(obs, target, fakeStore().store, sleep);
    const sets = obs.calls.filter((c) => c.request === 'SetSceneItemTransform');
    expect(sets.length).toBeGreaterThan(30);
    expect(sets[0].data.sceneItemTransform).toMatchObject({
      alignment: 0,
      positionX: 300,
      positionY: 150,
    });
    const angles = sets.slice(1, -1).map((c) => c.data.sceneItemTransform.rotation);
    expect(Math.max(...angles)).toBeGreaterThan(300);
    expect(sets.at(-1)?.data).toEqual({
      sceneName: 'Live',
      sceneItemId: 7,
      sceneItemTransform: { alignment: 5, positionX: 100, positionY: 50, rotation: 0 },
    });
  });

  it('puts the source back even when OBS fails half way', async () => {
    const obs = fakeObs();
    let sets = 0;
    const real = obs.call.getMockImplementation();
    obs.call.mockImplementation(async (request: string, data: unknown) => {
      if (request === 'SetSceneItemTransform' && ++sets === 5) throw new Error('boom');
      return real?.(request, data) as never;
    });
    await expect(barrelRoll(obs, target, fakeStore().store, sleep)).rejects.toThrow('boom');
    expect(obs.calls.at(-1)?.data.sceneItemTransform).toEqual({
      alignment: 5,
      positionX: 100,
      positionY: 50,
      rotation: 0,
    });
  });
});

describe('the saved position', () => {
  it('is stored before the source first moves and dropped once it is back', async () => {
    const { rows, store } = fakeStore();
    const obs = fakeObs();
    const real = obs.call.getMockImplementation();
    const storedAtMove: boolean[] = [];
    obs.call.mockImplementation(async (request: string, data: unknown) => {
      if (request === 'SetSceneItemTransform') storedAtMove.push(rows.size === 1);
      return real?.(request, data) as never;
    });
    await barrelRoll(obs, target, store, sleep);
    expect(storedAtMove.every(Boolean)).toBe(true);
    expect(rows.size).toBe(0);
  });

  it('puts the source back after OBS disconnected, or the service restarted, mid-roll', async () => {
    const { rows, store } = fakeStore();
    await expect(barrelRoll(disconnecting(5), target, store, sleep)).rejects.toThrow();
    expect([...rows.values()]).toEqual([{ ...target, transform: home }]);

    const back = fakeObs();
    await restoreSources(back, store);

    expect(back.calls.at(-1)?.data.sceneItemTransform).toEqual(home);
    expect(rows.size).toBe(0);
  });

  it('is not overwritten by a half-turned one', async () => {
    const { rows, store } = fakeStore();
    await store.save({ ...target, transform: home });
    const obs = fakeObs({ alignment: 0, positionX: 300, positionY: 150, rotation: 90 });
    await barrelRoll(obs, target, store, sleep);
    // Put back first, read again, and the stored one is what it ends on.
    const first = obs.calls.find((c) => c.request === 'SetSceneItemTransform');
    expect(first?.data.sceneItemTransform).toEqual(home);
    expect(rows.size).toBe(0);
  });

  it('is forgotten when the source no longer exists, and kept on any other failure', async () => {
    const { rows, store } = fakeStore();
    await store.save({ ...target, transform: home });
    const obs = fakeObs();
    obs.call.mockRejectedValueOnce(new Error('Not connected'));
    await restoreSources(obs, store);
    expect(rows.size).toBe(1);
    obs.call.mockRejectedValueOnce(Object.assign(new Error('No source'), { code: 600 }));
    await restoreSources(obs, store);
    expect(rows.size).toBe(0);
  });
});

describe('barrelRollEverywhere', () => {
  const inScenes = (scenes: Record<string, string[]>) => {
    const obs = fakeObs();
    const real = obs.call.getMockImplementation();
    obs.call.mockImplementation(async (request: string, data: unknown) => {
      if (request === 'GetSceneList') {
        return { scenes: Object.keys(scenes).map((sceneName) => ({ sceneName })) } as never;
      }
      if (request === 'GetSceneItemList') {
        const { sceneName } = data as { sceneName: string };
        return { sceneItems: scenes[sceneName].map((sourceName) => ({ sourceName })) } as never;
      }
      return real?.(request, data) as never;
    });
    return obs;
  };

  it('turns the source in each scene that has it, and puts all of them back', async () => {
    const obs = inScenes({ Left: ['Cam'], Right: ['Game', 'Cam'], Ending: ['Game'] });
    const { rows, store } = fakeStore();
    await barrelRollEverywhere(obs, 'Cam', store, sleep);
    const moves = obs.calls.filter((c) => c.request === 'SetSceneItemTransform');
    expect(new Set(moves.map((m) => m.data.sceneName))).toEqual(new Set(['Left', 'Right']));
    for (const scene of ['Left', 'Right']) {
      const last = moves.filter((m) => m.data.sceneName === scene).at(-1);
      expect(last?.data.sceneItemTransform).toEqual(home);
    }
    expect(rows.size).toBe(0);
  });

  it('says so when no scene has it', async () => {
    const obs = inScenes({ Left: ['Game'] });
    await expect(barrelRollEverywhere(obs, 'Cam', fakeStore().store, sleep)).rejects.toThrow(
      'no scene has the source "Cam"',
    );
  });
});

describe('cameraFrames', () => {
  it('sends small pictures of the source for the asked time, at most 30 seconds', async () => {
    const obs = fakeObs();
    const frames: string[] = [];
    await cameraFrames(
      obs,
      { sourceName: 'Cam', seconds: 2 },
      async (i) => void frames.push(i),
      sleep,
    );
    expect(frames).toHaveLength(5);
    expect(obs.calls[0]).toEqual({
      request: 'GetSourceScreenshot',
      data: {
        sourceName: 'Cam',
        imageFormat: 'jpg',
        imageWidth: 160,
        imageHeight: 144,
        imageCompressionQuality: 60,
      },
    });
    frames.length = 0;
    await cameraFrames(
      obs,
      { sourceName: 'Cam', seconds: 999 },
      async (i) => void frames.push(i),
      sleep,
    );
    expect(frames).toHaveLength(75);
  });
});
