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
  /** Set on chat lines, so a ban or a deletion can find them again. */
  chat?: { userId: string; username: string; messageId: string | null };
}

export function platformTag(platform: string): string {
  return `[${PLATFORM_LABELS[platform] ?? escapeText(platform, 20)}]`;
}

export const moderatorName = (data: Record<string, unknown>): string =>
  data.moderatorUsername ? escapeText(data.moderatorUsername, NAME_LIMIT) : '';

function timeoutSeconds(data: Record<string, unknown>): number {
  const given = Number(data.durationSeconds ?? data.banDurationSeconds);
  if (given > 0) return Math.round(given);
  const between = Date.parse(String(data.endsAt)) - Date.parse(String(data.bannedAt));
  return between > 0 ? Math.round(between / 1000) : 0;
}

/** A temporary ban is a timeout, whatever the platform calls it. */
function modType(event: StreamEvent): 'ban' | 'timeout' {
  return event.type === 'timeout' || event.data.banType === 'temporary' ? 'timeout' : 'ban';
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
  const tag = platformTag(event.platform);
  const said = (text: unknown) => (text ? `: ${escapeText(text)}` : '');
  const info = (icon: string, what: string) => ({ line: `${icon} ${tag} **${who}** ${what}` });
  const mod = () => {
    const kind = modType(event);
    const by = moderatorName(data);
    const seconds = timeoutSeconds(data);
    const what =
      kind === 'ban' ? 'was banned' : `was timed out${seconds ? ` for ${seconds}s` : ''}`;
    const why = data.reason ? ` (${escapeText(data.reason, 200)})` : '';
    return {
      ...info(kind === 'ban' ? '🔨' : '⏱️', `${what}${by ? ` by **${by}**` : ''}${why}`),
      dedupeKey: `${event.platform}:${kind}:${(event.source?.username ?? '').toLowerCase()}`,
    };
  };

  switch (event.type) {
    case 'chat.message':
    case 'chat.command': {
      const text = escapeText(data.text ?? data.message ?? data.rawText);
      if (!text) return null;
      return {
        line: `${tag} **${who}:** ${text}`,
        chat: {
          userId: String(event.source?.userId ?? '').slice(0, 255),
          username: String(event.source?.username ?? '')
            .toLowerCase()
            .slice(0, 255),
          messageId: data.messageId ? String(data.messageId).slice(0, 255) : null,
        },
      };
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
    case 'timeout':
      return mod();
    default:
      return null;
  }
}
