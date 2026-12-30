/**
 * The screen toys an overlay cannot do on its own, because they act on an OBS source: a barrel
 * roll of one source, and pictures of a camera for the handheld overlay.
 */

export interface ObsCaller {
  // biome-ignore lint/suspicious/noExplicitAny: obs-websocket-js's typed call, kept loose for fakes
  call(request: any, data?: any): Promise<any>;
}

export interface Transform {
  alignment: number;
  positionX: number;
  positionY: number;
  rotation: number;
  width: number;
  height: number;
  boundsType?: string;
  boundsWidth?: number;
  boundsHeight?: number;
}

export type Sleep = (ms: number) => Promise<void>;
const realSleep: Sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const ALIGN = { left: 1, right: 2, top: 4, bottom: 8 };
const ROLL_STEPS = 45;
const ROLL_STEP_MS = 40;
const FRAME_MS = 400;
const MAX_SECONDS = 30;

/** OBS positions a source by an anchor (its alignment) and rotates it about that anchor. */
export function centreOf(t: Transform): { x: number; y: number } {
  const boxed = !!t.boundsType && t.boundsType !== 'OBS_BOUNDS_NONE';
  const width = boxed ? (t.boundsWidth ?? t.width) : t.width;
  const height = boxed ? (t.boundsHeight ?? t.height) : t.height;
  const dx = t.alignment & ALIGN.left ? width / 2 : t.alignment & ALIGN.right ? -width / 2 : 0;
  const dy = t.alignment & ALIGN.top ? height / 2 : t.alignment & ALIGN.bottom ? -height / 2 : 0;
  const angle = (t.rotation * Math.PI) / 180;
  return {
    x: t.positionX + dx * Math.cos(angle) - dy * Math.sin(angle),
    y: t.positionY + dx * Math.sin(angle) + dy * Math.cos(angle),
  };
}

export interface SourceTarget {
  sceneName: string;
  sourceName: string;
}

export interface RestoreStore {
  load(target: SourceTarget): Promise<Record<string, number> | null>;
  save(row: SourceTarget & { transform: Record<string, number> }): Promise<void>;
  clear(target: SourceTarget): Promise<void>;
  list(): Promise<(SourceTarget & { transform: Record<string, number> })[]>;
}

/** obs-websocket's "resource not found": the source or scene was renamed or removed. */
const NOT_FOUND = 600;

async function move(
  obs: ObsCaller,
  sceneName: string,
  sceneItemId: number,
  transform: Record<string, number>,
): Promise<void> {
  await obs.call('SetSceneItemTransform', {
    sceneName,
    sceneItemId,
    sceneItemTransform: transform,
  });
}

/** Puts a source back where the store says it was. The entry stays until OBS has taken it. */
async function restore(obs: ObsCaller, target: SourceTarget, store: RestoreStore): Promise<void> {
  const transform = await store.load(target);
  if (!transform) return;
  try {
    const { sceneItemId } = await obs.call('GetSceneItemId', target);
    await move(obs, target.sceneName, sceneItemId, transform);
  } catch (err) {
    if ((err as { code?: number }).code !== NOT_FOUND) throw err;
  }
  await store.clear(target);
}

/** After a (re)connect: every source a toy left turned goes back. */
export async function restoreSources(obs: ObsCaller, store: RestoreStore): Promise<void> {
  for (const { sceneName, sourceName } of await store.list()) {
    // One that cannot be moved now is kept and tried again at the next connect or roll.
    await restore(obs, { sceneName, sourceName }, store).catch(() => {});
  }
}

export async function barrelRoll(
  obs: ObsCaller,
  target: SourceTarget,
  store: RestoreStore,
  sleep: Sleep = realSleep,
): Promise<void> {
  const { sceneName, sourceName } = target;
  // Left over from a roll that was cut off: that position is the real one, not what OBS has now.
  await restore(obs, { sceneName, sourceName }, store);
  const { sceneItemId } = await obs.call('GetSceneItemId', { sceneName, sourceName });
  const { sceneItemTransform } = await obs.call('GetSceneItemTransform', {
    sceneName,
    sceneItemId,
  });
  const before = sceneItemTransform as Transform;
  const centre = centreOf(before);
  const { alignment, positionX, positionY, rotation } = before;
  await store.save({
    sceneName,
    sourceName,
    transform: { alignment, positionX, positionY, rotation },
  });
  try {
    for (let step = 0; step <= ROLL_STEPS; step++) {
      const progress = step / ROLL_STEPS;
      const eased = (1 - Math.cos(progress * Math.PI)) / 2;
      await move(obs, sceneName, sceneItemId, {
        alignment: 0,
        positionX: centre.x,
        positionY: centre.y,
        rotation: (before.rotation + eased * 360) % 360,
      });
      await sleep(ROLL_STEP_MS);
    }
  } finally {
    await restore(obs, { sceneName, sourceName }, store);
  }
}

/** Rolls a source in every scene that has it, all at once: it turns wherever it is on screen. */
export async function barrelRollEverywhere(
  obs: ObsCaller,
  sourceName: string,
  store: RestoreStore,
  sleep: Sleep = realSleep,
): Promise<void> {
  const { scenes } = (await obs.call('GetSceneList')) as { scenes: { sceneName: string }[] };
  const targets: SourceTarget[] = [];
  for (const { sceneName } of scenes) {
    const { sceneItems } = (await obs.call('GetSceneItemList', { sceneName })) as {
      sceneItems: { sourceName: string }[];
    };
    if (sceneItems.some((item) => item.sourceName === sourceName)) {
      targets.push({ sceneName, sourceName });
    }
  }
  if (targets.length === 0) throw new Error(`no scene has the source "${sourceName}"`);
  // Every roll puts its own source back, so all of them finish before a failure is told.
  const rolls = await Promise.allSettled(
    targets.map((target) => barrelRoll(obs, target, store, sleep)),
  );
  const failed = rolls.find((roll) => roll.status === 'rejected');
  if (failed) throw failed.reason;
}

export async function cameraFrames(
  obs: ObsCaller,
  target: { sourceName: string; seconds: number },
  send: (image: string) => Promise<void>,
  sleep: Sleep = realSleep,
): Promise<void> {
  const seconds = Math.min(MAX_SECONDS, Math.max(1, target.seconds || 6));
  const count = Math.floor((seconds * 1000) / FRAME_MS);
  for (let i = 0; i < count; i++) {
    const { imageData } = await obs.call('GetSourceScreenshot', {
      sourceName: target.sourceName,
      imageFormat: 'jpg',
      imageWidth: 160,
      imageHeight: 144,
      imageCompressionQuality: 60,
    });
    await send(imageData);
    await sleep(FRAME_MS);
  }
}
