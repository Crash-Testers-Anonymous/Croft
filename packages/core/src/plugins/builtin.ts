/**
 * Built-in action steps with real logic (as opposed to the dispatch-only steps in dispatch.ts).
 * Registered through the same ActionStep registry as every other step — core "dogfoods" the
 * Phase 13 plugin SDK for its own first-party behavior rather than special-casing it.
 *
 * Split into one file per domain (chat, variables, counters, loyalty, media, quotes, games,
 * stream-info, command-manage, misc) rather than one ~1,200-line file — each domain's steps only
 * ever change together, and a reviewer/contributor working on, say, the loyalty system no longer
 * needs to scroll past 8ball/roulette/counter code to get there. `shared.ts` holds the handful of
 * helpers genuinely used across domains (sendChatMessage, commandArgs, manifest(), ...); anything
 * used by only one domain lives in that domain's own file instead of migrating here "just in
 * case." registerBuiltinSteps below is the single entry point every consumer (core's index.ts,
 * this package's own test suite) imports — the split is purely internal organization, not a
 * change to the public shape of `registerBuiltinSteps({ db, publisher, wsBroadcast })`.
 */

import { registerAutomodSteps } from './builtin/automod.js';
import { formatCommandsMessage, registerChatSteps } from './builtin/chat.js';
import { registerChatFeatureSteps } from './builtin/chat-features.js';
import { registerCommandManageStep } from './builtin/command-manage.js';
import { registerCounterSteps } from './builtin/counters.js';
import { registerEffectSteps } from './builtin/effects.js';
import { registerFlowSteps } from './builtin/flow.js';
import { registerGameEffectSteps } from './builtin/game-effects.js';
import { registerGameSteps } from './builtin/games.js';
import { registerLightSteps } from './builtin/lights.js';
import { registerLoyaltySteps } from './builtin/loyalty.js';
import { registerMediaSteps } from './builtin/media.js';
import { registerMiscSteps } from './builtin/misc.js';
import { registerNowPlayingSteps } from './builtin/now-playing.js';
import { registerPointsGameSteps } from './builtin/points-games.js';
import { registerQueueSteps } from './builtin/queue.js';
import { registerQuoteSteps } from './builtin/quotes.js';
import { registerRafflePollSteps } from './builtin/raffles.js';
import { registerAvatarSteps } from './builtin/screen-avatars.js';
import { registerScreenBlockSteps } from './builtin/screen-block.js';
import { registerCatchSteps } from './builtin/screen-catch.js';
import { registerDropSteps } from './builtin/screen-drop.js';
import type { BuiltinStepDeps } from './builtin/shared.js';
import { registerStreamInfoSteps } from './builtin/stream-info.js';
import { registerStreamTimerSteps } from './builtin/stream-timers.js';
import { registerTranslateSteps } from './builtin/translate.js';
import { registerVariableSteps } from './builtin/variables.js';
import { registerViewerSteps } from './builtin/viewers.js';

export type { BuiltinStepDeps };
// Kept re-exported from this same path (rather than pointing callers at ./builtin/chat.js
// directly) so nothing outside this file needs to know about the internal per-domain split —
// see this module's own doc comment.
export { formatCommandsMessage };

export function registerBuiltinSteps(deps: BuiltinStepDeps): void {
  registerChatSteps(deps);
  registerAutomodSteps(deps);
  registerVariableSteps(deps);
  registerCounterSteps(deps);
  registerLoyaltySteps(deps);
  registerMediaSteps(deps);
  registerQuoteSteps(deps);
  registerGameSteps(deps);
  registerStreamInfoSteps(deps);
  registerCommandManageStep(deps);
  registerRafflePollSteps(deps);
  registerQueueSteps(deps);
  registerMiscSteps(deps);
  registerFlowSteps(deps);
  registerGameEffectSteps(deps);
  registerCatchSteps(deps);
  registerScreenBlockSteps(deps);
  registerDropSteps(deps);
  registerAvatarSteps(deps);
  registerPointsGameSteps(deps);
  registerEffectSteps(deps);
  registerViewerSteps(deps);
  registerStreamTimerSteps(deps);
  registerChatFeatureSteps(deps);
  registerTranslateSteps(deps);
  registerLightSteps(deps);
  registerNowPlayingSteps(deps);
}
