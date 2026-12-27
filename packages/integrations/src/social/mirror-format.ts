/** Turns one stream event into one line of the Discord mirror (STREAM-40). */
import type { StreamEvent } from '@streamtool/shared';

const PLATFORM_LABELS: Record<string, string> = {
  twitch: 'Twitch',
  youtube: 'YouTube',
  tiktok: 'TikTok',
  kick: 'Kick',
};
const TEXT_LIMIT = 500;
const NAME_LIMIT = 60;

export interface MirrorLine {
  line: string;
  /** Set for moderation events: two sources reporting the same action share it. */
  dedupeKey?: string;
}

/** Viewer text made plain: one line, no markdown or masked links; web addresses stay clickable. */
export function escapeText(value: unknown, limit = TEXT_LIMIT): string {
  let text = String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  if (text.length > limit) text = `${text.slice(0, limit)}…`;
  return text
    .split(/(https?:\/\/[^\s[\]()<>]+)/)
    .map((part, i) => (i % 2 ? part : part.replace(/[\\*_~`|>#[\]()<]/g, '\\$&')))
    .join('');
}

function money(data: Record<string, unknown>): string {
  if (data.amountDisplay) return escapeText(data.amountDisplay, NAME_LIMIT);
  return escapeText([data.amount, data.currency].filter((v) => v ?? false).join(' '), NAME_LIMIT);
}

/** null = this event is not mirrored. */
export function formatLine(event: StreamEvent): MirrorLine | null {
  // Discord's own messages would loop back into the channel they came from.
  if (event.platform === 'discord') return null;
  const data = (event.data ?? {}) as Record<string, unknown>;
  const who = escapeText(event.source?.displayName || event.source?.username, NAME_LIMIT);
  const tag = `[${PLATFORM_LABELS[event.platform] ?? escapeText(event.platform, 20)}]`;
  const said = (text: unknown) => (text ? `: ${escapeText(text)}` : '');
  const info = (icon: string, what: string) => ({ line: `${icon} ${tag} **${who}** ${what}` });
  const mod = (icon: string, what: string) => ({
    ...info(icon, what),
    dedupeKey: `${event.platform}:${event.type}:${(event.source?.username ?? '').toLowerCase()}`,
  });

  switch (event.type) {
    case 'chat.message':
    case 'chat.command': {
      const text = escapeText(data.text ?? data.message ?? data.rawText);
      return text ? { line: `${tag} **${who}:** ${text}` } : null;
    }
    case 'subscribe':
      return info('⭐', data.isGift ? 'received a gifted sub' : 'subscribed');
    case 'subscribe.milestone': {
      const months = Number(data.cumulativeMonths ?? data.memberMonths ?? data.months) || 0;
      return info('⭐', `resubscribed${months ? ` (${months} months)` : ''}${said(data.message)}`);
    }
    case 'subscribe.gift': {
      const count = Number(data.total ?? data.count) || 0;
      // YouTube sends one of these per person who receives a membership.
      if (event.platform === 'youtube') return info('🎁', 'received a gifted membership');
      return info('🎁', `gifted ${count || 'some'} sub${count === 1 ? '' : 's'}`);
    }
    case 'gift': {
      if (data.giftCount) {
        return info('🎁', `gifted ${Number(data.giftCount) || 'some'} memberships`);
      }
      const name = escapeText(data.giftName ?? 'a gift', NAME_LIMIT);
      const times = Number(data.repeatCount) || 1;
      return info('🎁', `sent ${name}${times > 1 ? ` ×${times}` : ''}`);
    }
    case 'cheer':
      return info('💎', `cheered ${Number(data.bits) || 0} bits${said(data.message)}`);
    case 'superchat':
      return info('💰', `Super Chat ${money(data)}${said(data.comment)}`);
    case 'donation':
    case 'kofi.donation':
      return info('💰', `donated ${money(data)}${said(data.message)}`);
    case 'raid':
      return info('🚀', `raided with ${Number(data.viewers) || 0} viewers`);
    case 'ban':
      return mod('🔨', `was banned${data.reason ? ` (${escapeText(data.reason, 200)})` : ''}`);
    case 'timeout': {
      const seconds = Number(data.durationSeconds) || 0;
      return mod('⏱️', `was timed out${seconds ? ` for ${seconds}s` : ''}`);
    }
    case 'message.delete':
      // Who the source is differs per platform, so no name; each deletion is its own line.
      return { line: `🗑️ ${tag} a message was deleted` };
    default:
      return null;
  }
}
