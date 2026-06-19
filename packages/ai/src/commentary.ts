/** Event commentary: personas configured for it react to subs/raids/donations/etc with generated hype text. */
import { createLogger, type StreamEvent } from '@streamtool/shared';
import type { Persona } from './repo.js';
import { dispatchReply, generateOnly, type RespondDeps } from './respond.js';

const log = createLogger('ai');

function describeEvent(event: StreamEvent): string {
  const who = event.source.displayName || event.source.username;
  const data = event.data as Record<string, unknown>;
  switch (event.type) {
    case 'follow':
      return `${who} just followed the channel.`;
    case 'subscribe':
      return `${who} just subscribed${data.tier ? ` at tier ${data.tier}` : ''}.`;
    case 'subscribe.gift':
      return `${who} gifted ${data.count ?? 1} sub(s) to the channel.`;
    case 'subscribe.milestone':
      return `${who} just hit a ${data.months ?? '?'}-month sub anniversary.`;
    case 'raid':
      return `${who} is raiding the channel with ${data.viewerCount ?? 'a bunch of'} viewers.`;
    case 'host':
      return `${who} is hosting the channel.`;
    case 'cheer':
      return `${who} cheered ${data.bits ?? '?'} bits.`;
    case 'superchat':
      return `${who} sent a superchat${data.amount ? ` of ${data.amount}` : ''}${data.message ? `: "${data.message}"` : ''}.`;
    case 'donation':
      return `${who} donated${data.amount ? ` ${data.amount}` : ''}${data.message ? `: "${data.message}"` : ''}.`;
    case 'gift':
      return `${who} sent a gift${data.giftName ? `: ${data.giftName}` : ''}.`;
    case 'redeem':
      return `${who} redeemed "${data.rewardTitle ?? 'a channel point reward'}".`;
    default:
      return `Event "${event.type}" happened, triggered by ${who}.`;
  }
}

export async function generateCommentary(
  deps: RespondDeps,
  persona: Persona,
  event: StreamEvent,
): Promise<void> {
  const prompt = `${describeEvent(event)}\nReact to this in character, briefly (1-2 sentences).`;
  let text: string;
  try {
    text = await generateOnly(deps, persona, prompt);
  } catch (err) {
    log.error('event commentary failed', { personaId: persona.id, error: err });
    return;
  }
  await dispatchReply(deps.publisher, persona, text, event.platform);
}
