/**
 * Twitch Chat over the IRC-over-WebSocket gateway (wss://irc-ws.chat.twitch.tv).
 * Raw IRC rather than tmi.js — same protocol, one dependency fewer. Handles
 * PRIVMSG (chat.message/chat.command), CLEARCHAT (ban/timeout), CLEARMSG
 * (message.delete), and JOIN/PART (viewer.join/leave, best-effort — Twitch
 * only sends membership events reliably in smaller channels).
 */
import type { StreamEvent } from '@streamtool/shared';
import type { Redis } from 'ioredis';
import WebSocket from 'ws';
import type { TwitchAccount } from './auth.js';
import { publishEvent } from './redis.js';

const CHAT_WS_URL = 'wss://irc-ws.chat.twitch.tv:443';
const COMMAND_PREFIX = '!';

type Draft = Omit<StreamEvent, 'id' | 'timestamp'>;

interface ParsedIrcMessage {
  tags: Record<string, string>;
  prefix: string;
  command: string;
  params: string[];
}

function parseIrcLine(line: string): ParsedIrcMessage | null {
  if (!line) return null;
  let rest = line;
  let tags: Record<string, string> = {};

  if (rest.startsWith('@')) {
    const spaceIdx = rest.indexOf(' ');
    const rawTags = rest.slice(1, spaceIdx);
    rest = rest.slice(spaceIdx + 1);
    tags = Object.fromEntries(
      rawTags.split(';').map((pair) => {
        const [k, v = ''] = pair.split('=');
        return [k, decodeURIComponent(v.replace(/\\s/g, ' '))];
      }),
    );
  }

  let prefix = '';
  if (rest.startsWith(':')) {
    const spaceIdx = rest.indexOf(' ');
    prefix = rest.slice(1, spaceIdx);
    rest = rest.slice(spaceIdx + 1);
  }

  const trailingIdx = rest.indexOf(' :');
  let paramsPart: string;
  let trailing: string | null = null;
  if (trailingIdx >= 0) {
    paramsPart = rest.slice(0, trailingIdx);
    trailing = rest.slice(trailingIdx + 2);
  } else {
    paramsPart = rest;
  }

  const parts = paramsPart.split(' ').filter(Boolean);
  const command = parts.shift() ?? '';
  const params = trailing !== null ? [...parts, trailing] : parts;

  return { tags, prefix, command, params };
}

export class TwitchChatClient {
  private ws: WebSocket | null = null;
  private closedByUs = false;
  private pingTimer: NodeJS.Timeout | null = null;

  constructor(
    private readonly account: TwitchAccount,
    private readonly channelLogin: string,
    private readonly publisher: Redis,
  ) {}

  connect(): void {
    this.closedByUs = false;
    const ws = new WebSocket(CHAT_WS_URL);
    this.ws = ws;

    ws.on('open', () => {
      ws.send('CAP REQ :twitch.tv/tags twitch.tv/commands twitch.tv/membership');
      ws.send(`PASS oauth:${this.account.accessToken}`);
      ws.send(`NICK ${this.account.username?.toLowerCase() ?? 'justinfan12345'}`);
      ws.send(`JOIN #${this.channelLogin.toLowerCase()}`);
      this.schedulePing();
    });
    ws.on('message', (raw) => this.handleLines(raw.toString()));
    ws.on('close', () => {
      if (this.pingTimer) clearInterval(this.pingTimer);
      if (!this.closedByUs) {
        console.warn('[twitch] chat socket closed unexpectedly, reconnecting in 2s');
        setTimeout(() => this.connect(), 2000);
      }
    });
    ws.on('error', (err) => console.error('[twitch] chat socket error:', err));
  }

  disconnect(): void {
    this.closedByUs = true;
    if (this.pingTimer) clearInterval(this.pingTimer);
    this.ws?.close();
  }

  /** Low-level send — callers (commands.ts) MUST route through the outbound rate limiter, never call this directly for user-triggered sends. */
  sendRaw(text: string): void {
    this.ws?.send(`PRIVMSG #${this.channelLogin.toLowerCase()} :${text}`);
  }

  private schedulePing(): void {
    this.pingTimer = setInterval(() => this.ws?.send('PING :tmi.twitch.tv'), 4 * 60 * 1000);
  }

  private handleLines(raw: string): void {
    for (const line of raw.split('\r\n')) {
      if (line) this.handleLine(line);
    }
  }

  private handleLine(line: string): void {
    const msg = parseIrcLine(line);
    if (!msg) return;

    if (msg.command === 'PING') {
      this.ws?.send(`PONG :${msg.params[0] ?? 'tmi.twitch.tv'}`);
      return;
    }

    if (msg.command === 'PRIVMSG') {
      void this.handlePrivmsg(msg);
      return;
    }

    if (msg.command === 'CLEARCHAT') {
      void this.handleClearchat(msg);
      return;
    }

    if (msg.command === 'CLEARMSG') {
      void this.handleClearmsg(msg);
      return;
    }

    if (msg.command === 'JOIN' || msg.command === 'PART') {
      void this.handleMembership(msg);
    }
  }

  private async publish(draft: Draft): Promise<void> {
    await publishEvent(this.publisher, draft);
  }

  private async handlePrivmsg(msg: ParsedIrcMessage): Promise<void> {
    const text = msg.params[msg.params.length - 1] ?? '';
    const username = msg.tags['display-name'] || msg.prefix.split('!')[0] || 'unknown';
    const source = {
      userId: msg.tags['user-id'] ?? '',
      username: (msg.prefix.split('!')[0] || username).toLowerCase(),
      displayName: username,
    };
    const isCommand = text.startsWith(COMMAND_PREFIX);
    const [commandName, ...args] = isCommand ? text.slice(COMMAND_PREFIX.length).split(' ') : [];

    await this.publish({
      platform: 'twitch',
      type: isCommand ? 'chat.command' : 'chat.message',
      source,
      data: isCommand
        ? {
            command: commandName,
            args,
            rawText: text,
            badges: msg.tags.badges,
            bits: msg.tags.bits,
          }
        : { text, badges: msg.tags.badges, emotes: msg.tags.emotes, bits: msg.tags.bits },
      raw: msg.tags,
    });
  }

  private async handleClearchat(msg: ParsedIrcMessage): Promise<void> {
    const username = msg.params[0];
    if (!username) return; // bare CLEARCHAT = chat cleared entirely, not a per-user action
    const banDuration = msg.tags['ban-duration'];
    await this.publish({
      platform: 'twitch',
      type: banDuration ? 'timeout' : 'ban',
      source: { userId: msg.tags['target-user-id'] ?? '', username, displayName: username },
      data: { durationSeconds: banDuration ? Number(banDuration) : undefined },
      raw: msg.tags,
    });
  }

  private async handleClearmsg(msg: ParsedIrcMessage): Promise<void> {
    const username = msg.tags.login ?? '';
    await this.publish({
      platform: 'twitch',
      type: 'message.delete',
      source: { userId: '', username, displayName: username },
      data: { messageId: msg.tags['target-msg-id'], deletedText: msg.params[0] },
      raw: msg.tags,
    });
  }

  private async handleMembership(msg: ParsedIrcMessage): Promise<void> {
    const username = msg.prefix.split('!')[0];
    if (!username) return;
    await this.publish({
      platform: 'twitch',
      type: msg.command === 'JOIN' ? 'viewer.join' : 'viewer.leave',
      source: { userId: '', username, displayName: username },
      data: {},
    });
  }
}
