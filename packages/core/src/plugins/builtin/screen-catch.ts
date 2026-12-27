/** Catching game steps: catch.throw (!catch), catch.pokedex (!pokedex), catch.spawn. */
import { BALLS, type BallId } from '@streamtool/shared';
import { spawnRandom } from '../../games/catch-game.js';
import { mayShow, pushOverlay, reply, screenName, viewerOf } from '../../games/screen.js';
import * as repo from '../../repo.js';
import { registerActionStep } from '../registry.js';
import { type BuiltinStepDeps, commandArgs, manifest } from './shared.js';

/** `!catch`, `!catch great`, `!catch ultraball`: no word means the cheapest ball. */
export function ballFromArg(arg: string | undefined): BallId | null {
  const word = (arg ?? '').toLowerCase().replace(/ball$/, '');
  if (!word) return 'poke';
  return BALLS.find((b) => b.id === word)?.id ?? null;
}

export function registerCatchSteps(deps: BuiltinStepDeps): void {
  const { db, publisher } = deps;

  registerActionStep(manifest('catch.throw'), {
    type: 'catch.throw',
    schema: { type: 'object', properties: {} },
    async execute(context) {
      const event = context.event;
      const settings = await repo.getScreenSettings(db, 'catch');
      if (!settings.enabled || !(await mayShow(db, event))) return { ok: true };
      const name = screenName(event);
      const id = ballFromArg(commandArgs(event)[0]);
      const label = await repo.getCurrencyLabel(db);
      if (!id) {
        const list = BALLS.map((b) => `${b.id} (${settings.balls[b.id].cost} ${label})`).join(', ');
        await reply(publisher, event, `Balls: ${list}. Try !catch great`);
        return { ok: true };
      }
      const ball = settings.balls[id];
      const result = await repo.throwBall(db, viewerOf(event), ball, settings.maxThrows);
      if (result.status === 'poor') {
        await reply(publisher, event, `${name}, that ball costs ${ball.cost} ${label}.`);
      } else if (result.status === 'limit') {
        await reply(publisher, event, `${name}, you're out of throws for this one.`);
      }
      if (!('spawn' in result)) return { ok: true, output: { status: result.status } };

      const caught = result.status === 'caught';
      await pushOverlay(publisher, 'catch', 'catch.throw', {
        spawnId: result.spawn.id,
        user: name,
        ball: id,
        caught,
      });
      if (caught) await reply(publisher, event, `${name} caught ${result.spawn.name}!`);
      return { ok: true, output: { status: result.status } };
    },
  });

  registerActionStep(manifest('catch.pokedex'), {
    type: 'catch.pokedex',
    schema: { type: 'object', properties: {} },
    async execute(context) {
      const event = context.event;
      const settings = await repo.getScreenSettings(db, 'catch');
      if (!settings.enabled || !(await mayShow(db, event))) return { ok: true };
      const entries = await repo.getPokedex(db, event.platform, event.source.userId);
      const recent = [...entries]
        .sort((a, b) => b.firstCaughtAt.getTime() - a.firstCaughtAt.getTime())
        .slice(0, 5)
        .map((e) => e.name)
        .join(', ');
      await reply(
        publisher,
        event,
        entries.length === 0
          ? `${screenName(event)}, your Pokedex is empty. Type !catch when a Pokemon appears.`
          : `${screenName(event)}: ${entries.length} species. Latest: ${recent}`,
      );
      return { ok: true, output: { species: entries.length } };
    },
  });

  // For timers or channel-point redemptions that release one on demand.
  registerActionStep(manifest('catch.spawn'), {
    type: 'catch.spawn',
    schema: { type: 'object', properties: {} },
    async execute() {
      const settings = await repo.getScreenSettings(db, 'catch');
      if (!settings.enabled) return { ok: true };
      const spawn = await spawnRandom({ db, publisher });
      return { ok: true, output: { spawned: spawn?.name ?? null } };
    },
  });
}
