/**
 * `!light <colour>`: core checks that room lights are set up and the colour is real, the
 * integrations service does the rest. Silent while lights are not set up, so the starter command
 * changes nothing on an existing install.
 */
import { integrations } from '@streamtool/db';
import { LIGHT_COLOUR_NAMES, normaliseLightsSettings, parseColour } from '@streamtool/shared';
import { eq } from 'drizzle-orm';
import { publishCommand } from '../../redis.js';
import { registerActionStep } from '../registry.js';
import { reply } from './reply.js';
import { type BuiltinStepDeps, commandArgs, manifest } from './shared.js';

export function registerLightSteps(deps: BuiltinStepDeps): void {
  const { db, publisher } = deps;

  registerActionStep(manifest('lights.colour'), {
    type: 'lights.colour',
    schema: { type: 'object', properties: {} },
    async execute({ event }) {
      const [row] = await db
        .select()
        .from(integrations)
        .where(eq(integrations.name, 'homeassistant'));
      const settings = normaliseLightsSettings(row?.config);
      if (!row?.enabled || !settings.commandEnabled || !settings.entities.length) {
        return { ok: true };
      }
      const colour = parseColour(commandArgs(event).join(' '));
      if (!colour) {
        await reply(
          publisher,
          event,
          `Usage: !light <colour> (${LIGHT_COLOUR_NAMES.join(', ')} or #ff8800)`,
        );
        return { ok: true };
      }
      await publishCommand(publisher, {
        target: 'integrations',
        type: 'lights.colour',
        payload: { colour },
      });
      return { ok: true };
    },
  });
}
