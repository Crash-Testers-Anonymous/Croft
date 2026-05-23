/** Small tunables that matter more once a paid OpenAI-compatible endpoint is in the mix. */

/** How long to wait for a single chat completion before giving up. */
export const CHAT_TIMEOUT_MS = Number(process.env.AI_CHAT_TIMEOUT_MS ?? 60_000);

/**
 * Hard cap on a single prompt's length before it's sent to the model.
 * Nothing upstream (chat-trigger text, the REST test-prompt body) bounds
 * this otherwise, and an unbounded prompt is both a cost and an availability
 * risk against a real API. ~8000 chars is a rough token-budget-friendly
 * default, not a precise token count.
 */
export const MAX_PROMPT_CHARS = Number(process.env.AI_MAX_PROMPT_CHARS ?? 8000);

export function capPromptLength(text: string): string {
  if (text.length <= MAX_PROMPT_CHARS) return text;
  return `${text.slice(0, MAX_PROMPT_CHARS)}\n[...truncated]`;
}
