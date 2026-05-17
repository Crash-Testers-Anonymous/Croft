import { createServer } from 'node:http';
import { createDb } from '@streamtool/db';
import {
  COMMANDS_CHANNEL,
  type OutboundCommand,
  STREAM_EVENTS_CHANNEL,
  type StreamEvent,
} from '@streamtool/shared';
import { Redis } from 'ioredis';
import { BanManager } from './banManager.js';
import { createCommandHandler } from './commands.js';
import { PORT } from './config.js';
import { loadGoogleAccounts } from './googleAuth.js';
import { YoutubeChatPoller } from './poller.js';
import { ChatSendLimiter } from './rateLimiter.js';
import { YOUTUBE_SETUP_DOCS } from './setupDocs.js';

const REDIS_URL = process.env.REDIS_URL;

async function main() {
  if (!REDIS_URL) throw new Error('REDIS_URL is not set.');

  const db = createDb();
  const publisher = new Redis(REDIS_URL);
  const commandsSubscriber = new Redis(REDIS_URL);

  const accounts = await loadGoogleAccounts(db);
  const streamerAuth = accounts.find((a) => a.role === 'streamer') ?? null;
  const botAuth = accounts.find((a) => a.role === 'bot') ?? null;

  const publish = async (event: Omit<StreamEvent, 'id' | 'timestamp'>): Promise<void> => {
    const full: StreamEvent = {
      ...event,
      id: crypto.randomUUID(),
      timestamp: new Date().toISOString(),
    };
    await publisher.publish(STREAM_EVENTS_CHANNEL, JSON.stringify(full));
  };

  let poller: YoutubeChatPoller | null = null;

  if (!streamerAuth) {
    console.warn(
      '[youtube] no streamer platform_accounts row with a BYO OAuth client configured — ' +
        'connect YouTube from the Dashboard (see GET /setup). Health checks will pass but ' +
        'this service will not poll chat or accept commands until connected.',
    );
  } else {
    const banManager = new BanManager(db);
    const sendLimiter = new ChatSendLimiter();
    poller = new YoutubeChatPoller(streamerAuth, publish);

    await banManager.recoverPending(streamerAuth);
    await poller.start();

    const handleCommand = createCommandHandler({
      poller,
      streamerAuth,
      botAuth,
      sendLimiter,
      banManager,
    });

    commandsSubscriber.subscribe(COMMANDS_CHANNEL, (err) => {
      if (err) console.error(`[youtube] failed to subscribe to ${COMMANDS_CHANNEL}:`, err);
    });
    commandsSubscriber.on('message', (channel, message) => {
      if (channel !== COMMANDS_CHANNEL) return;
      let command: OutboundCommand;
      try {
        command = JSON.parse(message) as OutboundCommand;
      } catch (err) {
        console.error('[youtube] failed to parse command from Redis:', err);
        return;
      }
      handleCommand(command).catch((err) => {
        console.error(`[youtube] error handling command "${command.type}":`, err);
      });
    });
  }

  const server = createServer((req, res) => {
    if (req.url === '/health') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          service: 'youtube',
          status: 'ok',
          eventsChannel: STREAM_EVENTS_CHANNEL,
          accountsConnected: accounts.map((a) => a.role),
          live: poller?.isLive ?? false,
          liveChatId: poller?.currentLiveChatId ?? null,
        }),
      );
      return;
    }
    if (req.url === '/setup') {
      res.writeHead(200, { 'content-type': 'text/markdown; charset=utf-8' });
      res.end(YOUTUBE_SETUP_DOCS);
      return;
    }
    res.writeHead(404);
    res.end();
  });

  server.listen(PORT, () => {
    console.log(`[youtube] listening on :${PORT}`);
  });
}

main().catch((err) => {
  console.error('[youtube] fatal error during startup:', err);
  process.exit(1);
});
