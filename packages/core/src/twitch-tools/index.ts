/**
 * Lane B Twitch features: raid out (STREAM-24) and ad breaks (STREAM-23). Wires the services to Postgres, Redis and the
 * twitch service, and runs their one shared timer.
 */
import { type Database, hasTwitchScope } from '@streamtool/db';
import { createLogger, type OutboundCommand, type StreamEvent } from '@streamtool/shared';
import type { Redis } from 'ioredis';
import { publishCommand, publishEvent } from '../redis.js';
import { isLive } from '../stream-session.js';
import { AdService, pgAdStore } from './ads.js';
import { CHAT_MAX_LENGTH, CHAT_PLATFORMS, type Say } from './common.js';
import { pgRaidStore, RaidService } from './raid-out.js';
import { getSettings, readBlob, writeBlob } from './settings.js';
import { httpTwitchTools, type TwitchTools } from './twitch-api.js';

const log = createLogger('core').child({ module: 'twitch-tools' });
const TICK_MS = 2_000;

export interface TwitchToolsDeps {
  db: Database;
  publisher: Redis;
  twitch?: TwitchTools;
}

export interface TwitchToolsService {
  db: Database;
  say: Say;
  hasScope: (scope: string) => Promise<boolean>;
  twitch: TwitchTools;
  raid: RaidService;
  ads: AdService;
  onEvent(event: StreamEvent): Promise<void>;
  start(): Promise<void>;
  stop(): void;
}

export function createTwitchTools(deps: TwitchToolsDeps): TwitchToolsService {
  const { db, publisher } = deps;
  const twitch = deps.twitch ?? httpTwitchTools();
  const command = (c: OutboundCommand) => publishCommand(publisher, c);
  const say: Say = async (message, platforms = CHAT_PLATFORMS) => {
    const text = message.slice(0, CHAT_MAX_LENGTH);
    for (const target of platforms) {
      await command({ target, type: 'chat.send', payload: { message: text } });
    }
  };
  const hasScope = (scope: string) => hasTwitchScope(db, scope);

  const raid = new RaidService({
    store: pgRaidStore(db),
    settings: () => getSettings(db, 'raid'),
    twitch,
    say,
  });

  const ads = new AdService({
    store: pgAdStore(db, {
      read: () => readBlob(db, 'ads-state'),
      write: (value) => writeBlob(db, 'ads-state', value),
    }),
    settings: () => getSettings(db, 'ads'),
    twitch,
    say,
    publish: (event) => publishEvent(publisher, event),
    canWarn: async () => (await isLive(db, 'twitch')) && (await hasScope('channel:read:ads')),
  });

  let timer: NodeJS.Timeout | undefined;
  let ticking = false;

  async function tick(): Promise<void> {
    if (ticking) return;
    ticking = true;
    try {
      await raid.tick().catch((err) => log.error('raid tick failed', { error: err }));
      await ads.tick().catch((err) => log.error('ad tick failed', { error: err }));
    } finally {
      ticking = false;
    }
  }

  return {
    db,
    say,
    hasScope,
    twitch,
    raid,
    ads,
    async onEvent(event: StreamEvent): Promise<void> {
      if (event.type === 'stream.offline' && event.platform === 'twitch') await raid.onOffline();
      if (event.type === 'ad.begin') await ads.onBegin(event);
    },
    /** Picks up whatever a restart interrupted, then keeps time. */
    async start(): Promise<void> {
      await raid.recover().catch((err) => log.error('recovery failed', { error: err }));
      timer = setInterval(() => void tick(), TICK_MS);
    },
    stop(): void {
      clearInterval(timer);
    },
  };
}
