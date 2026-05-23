import type { StreamEvent } from '@streamtool/shared';
import type { Persona } from './repo.js';
import type { TriggerConfig } from './types.js';

export type TriggerKind = 'mention' | 'command' | 'full-chat';

export interface ChatTriggerMatch {
  kind: TriggerKind;
  /** The text to send to the model — the message stripped of the command prefix, if any. */
  text: string;
}

function config(persona: Persona): TriggerConfig {
  return (persona.triggerConfig as TriggerConfig | null) ?? {};
}

function platformAllowed(persona: Persona, event: StreamEvent): boolean {
  const platforms = config(persona).platforms;
  return !platforms || platforms.length === 0 || platforms.includes(event.platform);
}

/** Chat mention/command/full-chat matching for chat.message and chat.command events. */
export function matchChatTrigger(persona: Persona, event: StreamEvent): ChatTriggerMatch | null {
  if (!persona.enabled || !platformAllowed(persona, event)) return null;
  const cfg = config(persona);

  if (event.type === 'chat.command') {
    const command = String((event.data as Record<string, unknown>).command ?? '').toLowerCase();
    if (cfg.commands?.some((c) => c.toLowerCase() === command)) {
      const args = (event.data as Record<string, unknown>).args;
      const text = Array.isArray(args) ? args.join(' ') : '';
      return { kind: 'command', text };
    }
    return null;
  }

  if (event.type !== 'chat.message') return null;
  const text = String((event.data as Record<string, unknown>).text ?? '');
  const lower = text.toLowerCase();

  if (cfg.chatMention) {
    const words = [persona.name, ...(cfg.triggerWords ?? [])].map((w) => w.toLowerCase());
    if (words.some((w) => w && lower.includes(w))) {
      return { kind: 'mention', text };
    }
  }
  if (cfg.fullChatMode) {
    return { kind: 'full-chat', text };
  }
  return null;
}

/** Which enabled personas should generate commentary for a non-chat StreamEvent. */
export function matchesEventCommentary(persona: Persona, event: StreamEvent): boolean {
  if (!persona.enabled || !platformAllowed(persona, event)) return false;
  const commentary = config(persona).eventCommentary;
  if (!commentary) return false;
  return commentary === 'all' || commentary.includes(event.type);
}

export function isModerationAssistEnabled(persona: Persona): boolean {
  return persona.enabled && Boolean(config(persona).moderationAssist);
}
