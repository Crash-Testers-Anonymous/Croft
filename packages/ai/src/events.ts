/** Routes inbound StreamEvents to persona triggers: chat response, moderation-assist, mood, commentary. */
import { createLogger, intEnv, type StreamEvent } from '@streamtool/shared';
import pLimit from 'p-limit';
import { generateCommentary } from './commentary.js';
import { isOnCooldown, markFired } from './cooldown.js';
import { type Flags, staticFlags } from './flags.js';
import { runModerationAssist } from './moderation.js';
import { activateMood } from './mood.js';
import type { Persona } from './repo.js';
import * as repo from './repo.js';
import { dispatchReply, type RespondDeps, respondWithMemory } from './respond.js';
import { isModerationAssistEnabled, matchChatTrigger, matchesEventCommentary } from './triggers.js';
import type { MoodModifiers } from './types.js';

const log = createLogger('ai');

// M11 in the engineering review: both fan-outs below used a bare Promise.all over every enabled
// persona, so an install with many personas enabled (or all matching the same commentary event)
// fired all of them as concurrent LLM calls at once — a thundering herd against whatever engine
// is configured (a self-hosted Ollama instance in particular has real concurrency limits before
// requests start queuing/timing out). Bounded here instead, same rationale as
// core/src/concurrency.ts's ConcurrencyLimiter bounding concurrent event handling. Overridable
// per-install since "how many personas someone runs" varies a lot more than most other tunables
// in this codebase.
const PERSONA_CONCURRENCY = intEnv('AI_PERSONA_CONCURRENCY', 3);

export async function handleStreamEvent(
  deps: RespondDeps,
  event: StreamEvent,
  sessionId: string,
  flags: Flags = staticFlags,
  /** Called once the personas are read: from there an answer may go out, so no second run. */
  begin: () => void = () => {},
): Promise<void> {
  const personas = await repo.listEnabledPersonas(deps.db);
  begin();

  for (const persona of personas) {
    activateMood(persona.id, event.type, persona.moodModifiers as MoodModifiers | null);
  }

  const limit = pLimit(PERSONA_CONCURRENCY);

  if (event.type === 'chat.message' || event.type === 'chat.command') {
    await Promise.all(
      personas.map((persona) =>
        limit(() => handleChatEvent(deps, persona, event, sessionId, flags)),
      ),
    );
    return;
  }

  await Promise.all(
    personas
      .filter((persona) => matchesEventCommentary(persona, event))
      .map((persona) =>
        limit(async () => {
          if (isOnCooldown(persona.id, persona.cooldownMs)) return;
          markFired(persona.id);
          await generateCommentary(deps, persona, event);
        }),
      ),
  );
}

async function handleChatEvent(
  deps: RespondDeps,
  persona: Persona,
  event: StreamEvent,
  sessionId: string,
  flags: Flags,
): Promise<void> {
  if (
    event.type === 'chat.message' &&
    isModerationAssistEnabled(persona) &&
    // Kill switch: on = no AI moderation calls (noisy or slow model mid-stream).
    !flags.bool('ops-ai-moderation-pause', false)
  ) {
    await runModerationAssist(deps, persona, event);
  }

  const match = matchChatTrigger(persona, event);
  if (!match) return;
  if (isOnCooldown(persona.id, persona.cooldownMs)) return;
  markFired(persona.id);

  try {
    const reply = await respondWithMemory(deps, persona, match.text, event.source, sessionId);
    await dispatchReply(deps.publisher, persona, reply, event.platform);
  } catch (err) {
    log.error('chat trigger failed', { personaId: persona.id, error: err });
  }
}
