/**
 * Shared "generate a reply and act on it" pipeline used by chat triggers,
 * command triggers, full-chat mode, and the REST test-prompt endpoint.
 * Event commentary uses generateOnly() instead — it has no memory scope.
 */
import type { Database } from '@streamtool/db';
import type { OutboundCommand, Platform, StreamEventSource } from '@streamtool/shared';
import type { Redis } from 'ioredis';
import { capPromptLength } from './config.js';
import type { ChatEngine } from './engines/index.js';
import { resolveScopeKey } from './memory-scope.js';
import { getMoodModelOverride, getMoodPromptAppend } from './mood.js';
import { publishCommand } from './redis.js';
import type { Persona } from './repo.js';
import * as repo from './repo.js';
import type { ChatMessage, MemoryScope, TriggerConfig } from './types.js';

export interface RespondDeps {
  db: Database;
  publisher: Redis;
  engine: ChatEngine;
}

function buildSystemPrompt(persona: Persona): string {
  const append = getMoodPromptAppend(persona.id);
  return append ? `${persona.systemPrompt}\n\n${append}` : persona.systemPrompt;
}

function resolveModel(persona: Persona): string {
  return getMoodModelOverride(persona.id) ?? persona.ollamaModel;
}

/** Generates a reply, persisting it to the persona's configured memory scope. Used for real triggers. */
export async function respondWithMemory(
  deps: RespondDeps,
  persona: Persona,
  userText: string,
  source: StreamEventSource,
  sessionId: string,
): Promise<string> {
  const text = capPromptLength(userText);
  const scopeKey = resolveScopeKey(persona.memoryScope as MemoryScope, source, sessionId);
  const history = await repo.loadMemory(deps.db, persona.id, scopeKey);
  const messages: ChatMessage[] = [
    { role: 'system', content: buildSystemPrompt(persona) },
    ...history,
    { role: 'user', content: text },
  ];
  const reply = await deps.engine.chat(resolveModel(persona), messages);
  await repo.appendMemory(deps.db, persona.id, scopeKey, [
    { role: 'user', content: text },
    { role: 'assistant', content: reply },
  ]);
  return reply;
}

/** Generates text with no memory persistence — event commentary and one-off classification prompts. */
export async function generateOnly(
  deps: RespondDeps,
  persona: Persona,
  userText: string,
): Promise<string> {
  const messages: ChatMessage[] = [
    { role: 'system', content: buildSystemPrompt(persona) },
    { role: 'user', content: capPromptLength(userText) },
  ];
  return deps.engine.chat(resolveModel(persona), messages);
}

/** Sends generated text wherever the persona's trigger_config says it should go. */
export async function dispatchReply(
  publisher: Redis,
  persona: Persona,
  text: string,
  platform: Platform,
): Promise<void> {
  const config = (persona.triggerConfig as TriggerConfig | null) ?? {};
  const commands: OutboundCommand[] = [];

  if (config.respondInChat) {
    const target = CONNECTOR_BY_PLATFORM[platform];
    if (target) {
      // Different connectors read different payload keys for chat.send
      // (see packages/twitch vs packages/youtube) — send both rather than
      // depending on that being unified first.
      commands.push({ target, type: 'chat.send', payload: { text, message: text } });
    }
  }
  if (config.speak && persona.voiceProfileId) {
    commands.push({
      target: 'tts',
      type: 'tts.speak',
      payload: { text, voiceProfileId: persona.voiceProfileId },
    });
  }

  await Promise.all(commands.map((command) => publishCommand(publisher, command)));
}

/** Maps a StreamEvent's platform to the Redis command target (connector service) that owns it. */
export const CONNECTOR_BY_PLATFORM: Partial<Record<Platform, string>> = {
  twitch: 'twitch',
  youtube: 'youtube',
  tiktok: 'tiktok',
  kick: 'kick',
  discord: 'integrations',
};
