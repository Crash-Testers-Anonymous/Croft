import type { EventType, Platform } from '@streamtool/shared';

export type MemoryScope = 'global' | 'per-user' | 'session';

/**
 * Shape of `personas.trigger_config`. Every capability is opt-in per persona so
 * several personas (DougDoug-style) can run at once with non-overlapping
 * triggers instead of every persona answering every message.
 */
export interface TriggerConfig {
  /** Respond when a chat message mentions the persona's name or a trigger word. */
  chatMention?: boolean;
  /** Extra words/phrases that count as a mention, matched case-insensitively. */
  triggerWords?: string[];
  /** Command names (without the connector's `!` prefix) that trigger this persona, e.g. ["ask", "gpt"]. */
  commands?: string[];
  /** Respond to every chat message, subject to `rateLimitMs`/`cooldownMs`. */
  fullChatMode?: boolean;
  /** Minimum ms between full-chat-mode responses; falls back to the persona's cooldownMs. */
  rateLimitMs?: number;
  /** Event types this persona generates commentary for. */
  eventCommentary?: EventType[] | 'all';
  /** Run every chat message through this persona as a moderation classifier. */
  moderationAssist?: boolean;
  /** Send generated text back to the originating platform's chat. */
  respondInChat?: boolean;
  /** Send generated text to TTS using the persona's voiceProfileId. */
  speak?: boolean;
  /** Restrict this persona to specific platforms; omitted/empty means all platforms. */
  platforms?: Platform[];
}

/** Shape of `personas.mood_modifiers`: an event type temporarily nudges persona behavior. */
export type MoodModifiers = Record<
  string,
  {
    durationMs: number;
    systemPromptAppend?: string;
    modelOverride?: string;
  }
>;

/** Provider-agnostic chat message — same shape Ollama and OpenAI-compatible APIs both accept. */
export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}
