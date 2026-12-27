/**
 * discord.send's handleCommand resolution logic: channelId > purpose > webhook precedence,
 * bot-authenticated sends vs. the original webhook path. Mocks discord.js's Client entirely —
 * this never opens a real gateway connection, it only exercises handleCommand's own branching.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IntegrationDeps } from '../types.js';

const FAKE_BOT_TOKEN = ['fake', 'bot', 'token'].join('-');
const mockSend = vi.fn();
const mockFetch = vi.fn();
let mockReadyCallback: (() => void) | undefined;

vi.mock('discord.js', () => {
  class FakeClient {
    channels = { fetch: mockFetch };
    on(event: string, cb: () => void) {
      if (event === 'ClientReady') mockReadyCallback = cb;
    }
    async login(_token: string) {
      mockReadyCallback?.();
    }
    async destroy() {}
  }
  return {
    Client: FakeClient,
    Events: { MessageCreate: 'MessageCreate', ClientReady: 'ClientReady' },
    GatewayIntentBits: { Guilds: 1, GuildMessages: 2, MessageContent: 4 },
    MessageFlags: { SuppressEmbeds: 4 },
  };
});

const { discordModule } = await import('./discord.js');

function deps(config: Record<string, unknown>): IntegrationDeps {
  return {
    db: {} as IntegrationDeps['db'],
    config,
    publish: vi.fn().mockResolvedValue(undefined),
    redis: {} as IntegrationDeps['redis'],
  };
}

describe('discord.send (handleCommand resolution precedence + send paths)', () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    mockSend.mockReset().mockResolvedValue(undefined);
    mockFetch.mockReset().mockResolvedValue({ isSendable: () => true, send: mockSend });
    global.fetch = vi.fn();
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('posts via webhook when no channelId/purpose is given (original, still-supported path)', async () => {
    vi.mocked(global.fetch).mockResolvedValue(new Response('', { status: 200 }));
    const webhookUrl = ['https://discord.com/api/webhooks', 'abc', 'def'].join('/');
    const instance = discordModule.create(
      deps({ webhooks: [{ name: 'alerts', url: webhookUrl }] }),
    );
    const result = await instance.handleCommand?.('discord.send', {
      webhook: 'alerts',
      message: 'hello',
    });
    expect(result?.ok).toBe(true);
    expect(global.fetch).toHaveBeenCalledWith(webhookUrl, expect.any(Object));
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('errors when the named webhook does not exist', async () => {
    const instance = discordModule.create(deps({ webhooks: [] }));
    const result = await instance.handleCommand?.('discord.send', {
      webhook: 'nope',
      message: 'hi',
    });
    expect(result?.ok).toBe(false);
    expect(result?.error).toMatch(/no Discord webhook configured/);
  });

  // M2 in the engineering review: this send path previously bypassed the SSRF guard entirely and
  // never validated the configured webhook URL actually pointed at Discord.
  it('refuses to send to a webhook URL that is not discord.com/discordapp.com (SSRF guard, M2)', async () => {
    const instance = discordModule.create(
      deps({ webhooks: [{ name: 'evil', url: 'http://169.254.169.254/latest/meta-data' }] }),
    );
    const result = await instance.handleCommand?.('discord.send', {
      webhook: 'evil',
      message: 'hi',
    });
    expect(result?.ok).toBe(false);
    expect(result?.error).toMatch(/discord\.com.*discordapp\.com|refusing to send/);
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('refuses a non-https discord.com URL', async () => {
    const instance = discordModule.create(
      deps({ webhooks: [{ name: 'insecure', url: 'http://discord.com/api/webhooks/abc/def' }] }),
    );
    const result = await instance.handleCommand?.('discord.send', {
      webhook: 'insecure',
      message: 'hi',
    });
    expect(result?.ok).toBe(false);
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('accepts a legacy discordapp.com webhook host', async () => {
    vi.mocked(global.fetch).mockResolvedValue(new Response('', { status: 200 }));
    const webhookUrl = 'https://discordapp.com/api/webhooks/abc/def';
    const instance = discordModule.create(
      deps({ webhooks: [{ name: 'legacy', url: webhookUrl }] }),
    );
    const result = await instance.handleCommand?.('discord.send', {
      webhook: 'legacy',
      message: 'hi',
    });
    expect(result?.ok).toBe(true);
  });

  it('sends the webhook fetch with an AbortSignal (timeout wiring, M2)', async () => {
    vi.mocked(global.fetch).mockResolvedValue(new Response('', { status: 200 }));
    const webhookUrl = 'https://discord.com/api/webhooks/abc/def';
    const instance = discordModule.create(
      deps({ webhooks: [{ name: 'alerts', url: webhookUrl }] }),
    );
    await instance.handleCommand?.('discord.send', { webhook: 'alerts', message: 'hi' });
    expect(global.fetch).toHaveBeenCalledWith(
      webhookUrl,
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
  });

  it('bot-sends to an explicit channelId instead of using a webhook, once the bot is connected', async () => {
    const instance = discordModule.create(deps({ botToken: FAKE_BOT_TOKEN }));
    await instance.enable({});
    const result = await instance.handleCommand?.('discord.send', {
      channelId: '111',
      message: 'reply here',
    });
    expect(result?.ok).toBe(true);
    expect(mockFetch).toHaveBeenCalledWith('111');
    expect(mockSend).toHaveBeenCalledWith(expect.objectContaining({ content: 'reply here' }));
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('resolves a purpose to its mapped channelId and bot-sends there', async () => {
    const instance = discordModule.create(
      deps({ botToken: FAKE_BOT_TOKEN, channels: [{ purpose: 'clips', channelId: '222' }] }),
    );
    await instance.enable({});
    const result = await instance.handleCommand?.('discord.send', {
      purpose: 'clips',
      message: 'new clip!',
    });
    expect(result?.ok).toBe(true);
    expect(mockFetch).toHaveBeenCalledWith('222');
  });

  it('errors when purpose has no matching channel mapping', async () => {
    const instance = discordModule.create(deps({ botToken: FAKE_BOT_TOKEN, channels: [] }));
    await instance.enable({});
    const result = await instance.handleCommand?.('discord.send', {
      purpose: 'clips',
      message: 'x',
    });
    expect(result?.ok).toBe(false);
    expect(result?.error).toMatch(/no Discord channel configured for purpose/);
  });

  it('errors when a channelId/purpose send is requested but the bot is not connected', async () => {
    const instance = discordModule.create(deps({})); // no botToken → enable() no-ops, never connects
    await instance.enable({});
    const result = await instance.handleCommand?.('discord.send', {
      channelId: '111',
      message: 'x',
    });
    expect(result?.ok).toBe(false);
    expect(result?.error).toMatch(/not connected/);
  });

  it('channelId takes precedence over purpose when both are given', async () => {
    const instance = discordModule.create(
      deps({ botToken: FAKE_BOT_TOKEN, channels: [{ purpose: 'clips', channelId: '222' }] }),
    );
    await instance.enable({});
    const result = await instance.handleCommand?.('discord.send', {
      channelId: '999',
      purpose: 'clips',
      message: 'x',
    });
    expect(result?.ok).toBe(true);
    expect(mockFetch).toHaveBeenCalledWith('999');
  });

  it('errors when the fetched channel is not sendable', async () => {
    mockFetch.mockResolvedValue({ isSendable: () => false });
    const instance = discordModule.create(deps({ botToken: FAKE_BOT_TOKEN }));
    await instance.enable({});
    const result = await instance.handleCommand?.('discord.send', {
      channelId: '111',
      message: 'x',
    });
    expect(result?.ok).toBe(false);
    expect(result?.error).toMatch(/not sendable/);
  });

  it('defaults to blocking all mentions unless allowMentions is explicitly set (bot-send path)', async () => {
    const instance = discordModule.create(deps({ botToken: FAKE_BOT_TOKEN }));
    await instance.enable({});
    await instance.handleCommand?.('discord.send', { channelId: '111', message: '@everyone hi' });
    expect(mockSend).toHaveBeenCalledWith(
      expect.objectContaining({ allowedMentions: { parse: [] } }),
    );
  });

  it('allows mentions through when allowMentions is explicitly set (bot-send path)', async () => {
    const instance = discordModule.create(deps({ botToken: FAKE_BOT_TOKEN }));
    await instance.enable({});
    await instance.handleCommand?.('discord.send', {
      channelId: '111',
      message: '@everyone hi',
      allowMentions: true,
    });
    expect(mockSend).toHaveBeenCalledWith(expect.objectContaining({ allowedMentions: undefined }));
  });
});

describe('discord mirror requests (webhook execute and edit, per Discord docs)', () => {
  const originalFetch = global.fetch;
  const url = ['https://discord.com/api/webhooks', '123', 'tok'].join('/');
  const make = () => discordModule.create(deps({ webhooks: [{ name: 'mods', url }] }));
  const run = (payload: Record<string, unknown>) =>
    make().handleCommand?.('discord.send', { webhook: 'mods', mirror: true, ...payload });

  beforeEach(() => {
    global.fetch = vi.fn();
  });
  afterEach(() => {
    global.fetch = originalFetch;
  });
  const call = () => vi.mocked(global.fetch).mock.calls[0] as [string, RequestInit];

  it('asks for the message id with wait=true', async () => {
    vi.mocked(global.fetch).mockResolvedValue(new Response('{"id":"999"}', { status: 200 }));
    // MessageFlags comes from discord.js, mocked above with the real value.
    expect(await run({ message: 'hi' })).toEqual({ ok: true, output: { id: '999' } });
    expect(call()[0]).toBe(`${url}?wait=true`);
    expect(JSON.parse(String(call()[1].body))).toEqual({
      content: 'hi',
      allowed_mentions: { parse: [], roles: [], users: [] },
      flags: 4,
    });
  });

  it('edits with PATCH and sends allowed_mentions again', async () => {
    vi.mocked(global.fetch).mockResolvedValue(new Response('{"id":"999"}', { status: 200 }));
    await run({ message: 'gone', editMessageId: '999' });
    expect(call()[0]).toBe(`${url}/messages/999`);
    expect(call()[1].method).toBe('PATCH');
    expect(JSON.parse(String(call()[1].body)).allowed_mentions.parse).toEqual([]);
  });

  it('marks a 400 as refused for good', async () => {
    vi.mocked(global.fetch).mockResolvedValue(
      new Response('{"code":200000,"message":"blocked"}', { status: 400 }),
    );
    expect(await run({ message: 'x' })).toMatchObject({ ok: false, output: { refused: true } });
  });
});
