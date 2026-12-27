/** Chat lines since the last tick, kept in memory so chat costs no database write per message. */
import type { StreamEvent } from '@streamtool/shared';

type Line = Pick<StreamEvent, 'type' | 'platform' | 'source' | 'data'>;

/** An account this install posts chat with, as platform_accounts stores it. */
export interface ChatAccount {
  platform: string;
  role: string;
  externalUserId: string | null;
  username: string | null;
  enabled: boolean;
}

/** Counted per sender, so the bot's own can be left out once the accounts are read. */
let pending = new Map<string, number>();

export function countChatLine(event: Line): void {
  if (event.platform === 'internal') return;
  if (event.type !== 'chat.message' && event.type !== 'chat.command') return;
  // Set by a connector that recognises its own posts (YouTube).
  if (event.data?.fromSelf) return;
  const key = JSON.stringify([event.platform, event.source.userId, event.source.username]);
  pending.set(key, (pending.get(key) ?? 0) + 1);
}

/** Posts go out as the bot account, or as the streamer where no bot is connected. */
function postingAccounts(accounts: ChatAccount[]): ChatAccount[] {
  const connected = accounts.filter((a) => a.enabled && a.externalUserId);
  return connected.filter(
    (a) =>
      a.role === 'bot' || !connected.some((b) => b.platform === a.platform && b.role === 'bot'),
  );
}

export function takeChatLines(accounts: ChatAccount[] = []): number {
  const own = postingAccounts(accounts);
  let lines = 0;
  for (const [key, count] of pending) {
    const [platform, userId, username] = JSON.parse(key) as string[];
    const isOwn = own.some(
      (a) =>
        a.platform === platform &&
        // Kick ids carry a "kick:" prefix in events.
        (userId === a.externalUserId ||
          userId === `${platform}:${a.externalUserId}` ||
          (!!a.username && username?.toLowerCase() === a.username.toLowerCase())),
    );
    if (!isOwn) lines += count;
  }
  pending = new Map();
  return lines;
}

export function hasPendingChatLines(): boolean {
  return pending.size > 0;
}
