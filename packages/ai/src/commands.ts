/**
 * Handles OutboundCommands targeted at "ai" — currently just `ollama.prompt`,
 * dispatched by core's action engine (packages/core/src/plugins/dispatch.ts).
 * That step is fire-and-forget on core's side today (no phase has wired up a
 * response consumer yet), so the contract here is forward-looking: core is
 * expected to pass a `requestId` in the payload, and the generated text (or
 * error) comes back as an `ollama.response` command targeted at "core" with
 * that same requestId, for whichever future action-engine phase reads it.
 */
import { createLogger, type OutboundCommand, type StreamEventSource } from '@streamtool/shared';
import { publishCommand } from './redis.js';
import { getPersona } from './repo.js';
import { generateOnly, type RespondDeps, respondWithMemory } from './respond.js';

const log = createLogger('ai');

interface OllamaPromptPayload {
  personaId: number;
  prompt: string;
  requestId?: string;
  scopeKey?: string;
  source?: StreamEventSource;
}

const FALLBACK_SOURCE: StreamEventSource = {
  userId: 'action-engine',
  username: 'action-engine',
  displayName: 'Action Engine',
};

export async function handleAiCommand(deps: RespondDeps, command: OutboundCommand): Promise<void> {
  if (command.type !== 'ollama.prompt') return;
  const payload = command.payload as unknown as OllamaPromptPayload;
  const { personaId, prompt, requestId } = payload;

  try {
    const persona = await getPersona(deps.db, Number(personaId));
    if (!persona) throw new Error(`persona ${personaId} not found`);
    if (!persona.enabled) throw new Error(`persona ${personaId} is disabled`);

    const text = payload.scopeKey
      ? await respondWithMemory(
          deps,
          persona,
          prompt,
          payload.source ?? FALLBACK_SOURCE,
          payload.scopeKey,
        )
      : await generateOnly(deps, persona, prompt);

    await publishCommand(deps.publisher, {
      target: 'core',
      type: 'ollama.response',
      payload: { requestId, personaId, text },
    });
  } catch (err) {
    log.error('ollama.prompt failed', { personaId, error: err });
    await publishCommand(deps.publisher, {
      target: 'core',
      type: 'ollama.response',
      payload: { requestId, personaId, error: (err as Error).message },
    });
  }
}
