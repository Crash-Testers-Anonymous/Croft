/**
 * Moderation-assist: runs a chat message through a persona configured as a
 * moderation classifier and, if flagged, publishes a `moderation.flag`
 * StreamEvent. This service never times out/bans/deletes directly — a
 * Dashboard-configured action with mod.timeout/mod.ban/mod.delete_message
 * steps (packages/core/src/plugins/dispatch.ts) is what actually acts on
 * the flag. That keeps ai from needing per-platform moderation permissions
 * and lets the streamer decide what "flagged" should do.
 */
import { createLogger, type StreamEvent } from '@streamtool/shared';
import { publishEvent } from './redis.js';
import type { Persona } from './repo.js';
import { generateOnly, type RespondDeps } from './respond.js';

const log = createLogger('ai');

interface ModerationVerdict {
  flagged: boolean;
  reason?: string;
  suggestedAction?: 'none' | 'delete' | 'timeout' | 'ban';
  durationSec?: number;
}

const OUTPUT_FORMAT_INSTRUCTIONS = `
You are moderating a live stream chat message using the policy above. Reply
with ONLY a single JSON object, no other text, matching this exact shape:
{"flagged": boolean, "reason": string, "suggestedAction": "none"|"delete"|"timeout"|"ban", "durationSec": number}
"durationSec" only matters when suggestedAction is "timeout"; use 0 otherwise.`;

function parseVerdict(raw: string): ModerationVerdict | undefined {
  try {
    // Models frequently wrap JSON in a code fence despite instructions not to.
    const match = raw.match(/\{[\s\S]*\}/);
    if (!match) return undefined;
    const parsed = JSON.parse(match[0]);
    if (typeof parsed.flagged !== 'boolean') return undefined;
    return parsed as ModerationVerdict;
  } catch {
    return undefined;
  }
}

export async function runModerationAssist(
  deps: RespondDeps,
  persona: Persona,
  event: StreamEvent,
): Promise<void> {
  const text = String((event.data as Record<string, unknown>).text ?? '');
  if (!text.trim()) return;

  const prompt = `${persona.systemPrompt}\n${OUTPUT_FORMAT_INSTRUCTIONS}\n\nMessage from ${event.source.displayName}: ${text}`;
  let raw: string;
  try {
    raw = await generateOnly(deps, persona, prompt);
  } catch (err) {
    log.error('moderation-assist call failed', { personaId: persona.id, error: err });
    return;
  }

  const verdict = parseVerdict(raw);
  if (!verdict?.flagged) return;

  await publishEvent(deps.publisher, {
    platform: event.platform,
    type: 'moderation.flag',
    source: event.source,
    data: {
      message: text,
      messageId: (event.data as Record<string, unknown>).messageId,
      reason: verdict.reason ?? 'unspecified',
      suggestedAction: verdict.suggestedAction ?? 'none',
      durationSec: verdict.durationSec,
      personaId: persona.id,
      personaName: persona.name,
    },
  });
}
