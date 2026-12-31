/**
 * The one place that knows about every integration. Adding a new
 * integration means: write src/integrations/<name>.ts exporting an
 * IntegrationModule, import it here, and add it to MODULES — registry.ts,
 * http.ts, and commands.ts are all generic over this list and never need to
 * change.
 */

import type { IntegrationModule } from '../types.js';
import { crowdcontrolModule } from './crowdcontrol.js';
import { discordModule } from './discord.js';
import { donorDriveModule } from './donordrive.js';
import { heartRateModule } from './heartrate.js';
import { homeAssistantModule } from './homeassistant.js';
import { httpPollModule } from './http-poll.js';
import { kofiModule } from './kofi.js';
import { liveProfessorModule } from './liveprofessor.js';
import { midiModule } from './midi.js';
import { minecraftModule } from './minecraft.js';
import { obsModule } from './obs.js';
import { oscModule } from './osc.js';
import { patreonModule } from './patreon.js';
import { paypalModule } from './paypal.js';
import { pulsoidModule } from './pulsoid.js';
import { rconModule } from './rcon.js';
import { blueskyModule, mastodonModule } from './social.js';
import { soundboardModule } from './soundboard.js';
import { streamElementsModule } from './streamelements.js';
import { throneModule } from './throne.js';
import { titsModule } from './tits.js';
import { voicemodModule } from './voicemod.js';
import { vtubeStudioModule } from './vtubestudio.js';
import { websocketClientModule } from './websocket-client.js';
import { x32Module } from './x32.js';

export const MODULES: IntegrationModule[] = [
  streamElementsModule,
  kofiModule,
  patreonModule,
  paypalModule,
  throneModule,
  donorDriveModule,
  pulsoidModule,
  heartRateModule,
  obsModule,
  vtubeStudioModule,
  titsModule,
  voicemodModule,
  soundboardModule,
  oscModule,
  midiModule,
  discordModule,
  crowdcontrolModule,
  websocketClientModule,
  httpPollModule,
  minecraftModule,
  liveProfessorModule,
  x32Module,
  rconModule,
  homeAssistantModule,
  blueskyModule,
  mastodonModule,
];
