/**
 * Counter (deaths, wins, or anything else a streamer wants to track) builtin action steps. Split
 * out of what used to be one 1,200+-line builtin.ts — see this directory's own index.ts for the
 * split rationale.
 */
import { publishCommand } from '../../redis.js';
import * as repo from '../../repo.js';
import { registerActionStep } from '../registry.js';
import { type BuiltinStepDeps, manifest, sendChatMessage } from './shared.js';

export function registerCounterSteps(deps: BuiltinStepDeps): void {
  const { db, publisher } = deps;

  // Pushes straight to the 'counter' overlay via the existing overlay.trigger command path
  // (packages/overlays/src/index.ts's handleOverlayTriggerCommand) — no new overlays-side command
  // handling needed, same trick song.request/song.skip use for the media-request overlay.
  async function notifyCounterOverlay(
    counterId: number,
    name: string,
    value: number,
  ): Promise<void> {
    await publishCommand(publisher, {
      target: 'overlays',
      type: 'overlay.trigger',
      payload: { overlay: 'counter', type: 'counter.update', data: { counterId, name, value } },
    });
  }

  registerActionStep(manifest('counter.increment'), {
    type: 'counter.increment',
    schema: {
      type: 'object',
      properties: { counterId: { type: 'number' }, amount: { type: 'number' } },
    },
    async execute(context, params) {
      const counterId = Number(params.counterId);
      const amount = Number(params.amount ?? 1);
      const result = await repo.adjustCounter(db, counterId, amount);
      if (!result) return { ok: true };
      await notifyCounterOverlay(counterId, result.name, result.value);
      await sendChatMessage(
        publisher,
        undefined,
        context.event.platform,
        `${result.name}: ${result.value}`,
      );
      return { ok: true, output: result };
    },
  });

  registerActionStep(manifest('counter.decrement'), {
    type: 'counter.decrement',
    schema: {
      type: 'object',
      properties: { counterId: { type: 'number' }, amount: { type: 'number' } },
    },
    async execute(context, params) {
      const counterId = Number(params.counterId);
      const amount = Number(params.amount ?? 1);
      const result = await repo.adjustCounter(db, counterId, -amount);
      if (!result) return { ok: true };
      await notifyCounterOverlay(counterId, result.name, result.value);
      await sendChatMessage(
        publisher,
        undefined,
        context.event.platform,
        `${result.name}: ${result.value}`,
      );
      return { ok: true, output: result };
    },
  });

  registerActionStep(manifest('counter.reset'), {
    type: 'counter.reset',
    schema: { type: 'object', properties: { counterId: { type: 'number' } } },
    async execute(context, params) {
      const counterId = Number(params.counterId);
      const result = await repo.resetCounter(db, counterId);
      if (!result) return { ok: true };
      await notifyCounterOverlay(counterId, result.name, result.value);
      await sendChatMessage(
        publisher,
        undefined,
        context.event.platform,
        `${result.name} reset to 0.`,
      );
      return { ok: true, output: result };
    },
  });

  registerActionStep(manifest('counter.get'), {
    type: 'counter.get',
    schema: { type: 'object', properties: { counterId: { type: 'number' } } },
    async execute(context, params) {
      const counterId = Number(params.counterId);
      const counter = await repo.getCounter(db, counterId);
      const name = counter?.name ?? 'Counter';
      const value = await repo.getCounterValue(db, counterId);
      await sendChatMessage(publisher, undefined, context.event.platform, `${name}: ${value}`);
      return { ok: true, output: { name, value } };
    },
  });
}
