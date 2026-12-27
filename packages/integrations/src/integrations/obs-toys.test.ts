/** The two screen toys that need OBS itself, against a fake OBS. */
import { describe, expect, it, vi } from 'vitest';
import { barrelRoll, cameraFrames, centreOf } from './obs-toys.js';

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
    await barrelRoll(obs, { sceneName: 'Live', sourceName: 'Cam' }, sleep);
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
    await expect(barrelRoll(obs, { sceneName: 'Live', sourceName: 'Cam' }, sleep)).rejects.toThrow(
      'boom',
    );
    expect(obs.calls.at(-1)?.data.sceneItemTransform).toEqual({
      alignment: 5,
      positionX: 100,
      positionY: 50,
      rotation: 0,
    });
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
