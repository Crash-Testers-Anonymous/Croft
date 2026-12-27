/** Action steps for the Twitch features, so chat commands and triggers can drive them. */
import type { StreamEvent } from '@streamtool/shared';

import { commandArgs, manifest } from '../plugins/builtin/shared.js';
import { registerActionStep } from '../plugins/registry.js';
import { ToolError } from './common.js';
import type { TwitchToolsService } from './index.js';

export function registerTwitchToolSteps(tools: TwitchToolsService): void {
  /** A refusal is an answer for chat; anything else is a real failure for the action log. */
  async function answering(run: () => Promise<unknown>) {
    try {
      return { ok: true, output: await run() };
    } catch (err) {
      if (!(err instanceof ToolError)) throw err;
      await tools.say(err.message, ['twitch']);
      return { ok: true };
    }
  }

  registerActionStep(manifest('raidout.vote'), {
    type: 'raidout.vote',
    schema: { type: 'object', properties: {} },
    async execute(context) {
      const choice = commandArgs(context.event)[0];
      await tools.raid.vote(context.event.platform, context.event.source.userId, choice);
      return { ok: true };
    },
  });

  registerActionStep(manifest('raidout.start'), {
    type: 'raidout.start',
    schema: { type: 'object', properties: { channel: { type: 'string' } } },
    async execute(context, params) {
      const channel = String(params.channel || commandArgs(context.event)[0] || '');
      return answering(() => tools.raid.raid(channel));
    },
  });

  registerActionStep(manifest('raidout.cancel'), {
    type: 'raidout.cancel',
    schema: { type: 'object', properties: {} },
    execute: () => answering(() => tools.raid.cancel()),
  });

  registerActionStep(manifest('panic.command'), {
    type: 'panic.command',
    schema: { type: 'object', properties: { mode: { type: 'string', enum: ['on', 'off'] } } },
    async execute(context, params) {
      const word = String(params.mode || commandArgs(context.event)[0] || '').toLowerCase();
      if (word !== 'off' && word !== 'undo') {
        const who = context.event.source.username || 'an action';
        return { ok: true, output: await tools.panic.activate(`Started by ${who}`) };
      }
      return answering(async () => {
        const result = await tools.panic.undo();
        await tools.say(
          result.ok
            ? 'Panic mode is off.'
            : 'Panic mode could not be fully undone. Check the Panic page in the dashboard.',
          ['twitch'],
        );
        return result;
      });
    },
  });

  const viewer = (event: StreamEvent) => ({
    platform: event.platform,
    userId: event.source.userId,
    username: event.source.username,
  });

  registerActionStep(manifest('vip.grant'), {
    type: 'vip.grant',
    schema: { type: 'object', properties: { minutes: { type: 'number' } } },
    async execute(context, params) {
      const data = context.event.data as { redeemed?: { cost?: number } } | undefined;
      const cost = Number(data?.redeemed?.cost);
      // Spent once: a second step must not refund the same payment again.
      if (data?.redeemed) delete data.redeemed;
      const who = viewer(context.event);
      const given = await tools.vip.grant(who, {
        minutes: Number(params.minutes) || undefined,
        refund: cost > 0 ? { kind: 'points', ...who, cost } : undefined,
      });
      return { ok: true, output: { given } };
    },
  });

  registerActionStep(manifest('vip.check'), {
    type: 'vip.check',
    schema: { type: 'object', properties: {} },
    async execute(context) {
      await tools.vip.check(viewer(context.event), commandArgs(context.event)[0]);
      return { ok: true };
    },
  });
}
